import type { Capability, WidgetApi } from "matrix-widget-api";
import { FAV_TYPE, RoomPicks, favContent, type RoomEvent } from "./favs";
import { currentDay, parseSchedule, type RawSchedule, type Schedule, type Talk } from "./schedule";
import { SETUP_CAPABILITY, SHARING, connect, initialTheme, readParams } from "./widget-connect";
import { demoPicks, DEMO_NAMES } from "./demo";
import { picksMessage } from "./message";

export const CONFERENCE = "40c3";
export const LIVE_URL = "https://api.events.ccc.de/congress/2026/schedule.json";
const REFRESH_MS = 15 * 60_000;
const PUBLISH_DELAY_MS = 1200;

const KEY = (k: string) => `de.minagawa.fahrplan.${CONFERENCE}.${k}`;

interface PowerLevels {
    users?: Record<string, number>;
    users_default?: number;
    events?: Record<string, number>;
    state_default?: number;
    events_default?: number;
}

export type View = "now" | "day" | "mine" | "room";
export type Phase = "loading" | "demo" | "ready" | "local";

function load<T>(k: string, fallback: T): T {
    try {
        const v = localStorage.getItem(KEY(k));
        return v === null ? fallback : (JSON.parse(v) as T);
    } catch {
        return fallback;
    }
}
function save(k: string, v: unknown): void {
    try {
        localStorage.setItem(KEY(k), JSON.stringify(v));
    } catch {
        /* storage blocked: per-viewer convenience only */
    }
}

export class Controller {
    readonly params = readParams();

    phase = $state<Phase>("loading");
    theme = $state<"light" | "dark">("light");
    schedule = $state.raw<Schedule | null>(null);
    live = $state(false); // schedule came from the API in this session
    loadError = $state("");
    now = $state(Date.now());

    view = $state<View>(load<View>("view", "now"));
    day = $state(1);
    query = $state("");
    track = $state(""); // "" = all tracks
    onlyPicked = $state(false); // schedule: only talks someone in the room starred
    open = $state<string | null>(null); // expanded talk
    person = $state<string | null>(null); // room view: one person's list

    /** My favourites, kept locally and mirrored into the room. */
    mine = $state(new Set<string>(load<string[]>("mine", [])));
    mineAt = load<number>("mineAt", 0);
    share = $state(load<boolean>("share", true));

    me = $state("");
    names = $state(new Map<string, string>());
    private namesAt = new Map<string, number>();
    powerLevels = $state.raw<PowerLevels>({});
    private plAt = -Infinity;
    picks = new RoomPicks(CONFERENCE);
    picksVersion = $state(0);

    api: WidgetApi | null = null;
    canReadRoom = $state(false);
    canSend = $state(false);
    canPost = $state(false);
    publishing = $state(false);
    pending = $state(false); // local change not yet in the room
    notice = $state("");
    error = $state("");

    private sentIds = new Set<string>();
    private publishTimer: ReturnType<typeof setTimeout> | null = null;

    // ---------------------------------------------------------------- derived

    byTalk = $derived.by(() => {
        void this.picksVersion;
        return this.picks.byTalk();
    });

    /** Others who share their picks (me included only if sharing). */
    people = $derived.by(() => {
        void this.picksVersion;
        return this.picks.sharing();
    });

    myTalks = $derived.by(() => {
        const s = this.schedule;
        if (!s) return [] as Talk[];
        return [...this.mine].map((id) => s.byId.get(id)).filter((t): t is Talk => !!t).sort((a, b) => a.start - b.start);
    });

    /** Picks whose talk is no longer in the schedule (cancelled or renamed upstream). */
    gone = $derived.by(() => {
        const s = this.schedule;
        return s ? [...this.mine].filter((id) => !s.byId.has(id)).length : 0;
    });

    private level(user: string): number {
        const pl = this.powerLevels;
        return pl.users?.[user] ?? pl.users_default ?? 0;
    }

    /** May I write the durable (state) copy? */
    canWriteState = $derived.by(() => {
        if (!this.me) return false;
        const pl = this.powerLevels;
        if (this.plAt === -Infinity) return false; // unknown: the timeline route always works
        return this.level(this.me) >= (pl.events?.[FAV_TYPE] ?? pl.state_default ?? 50);
    });

    membersCanWriteState = $derived.by(() => {
        const pl = this.powerLevels;
        if (this.plAt === -Infinity) return true; // unknown: do not nag
        return (pl.users_default ?? 0) >= (pl.events?.[FAV_TYPE] ?? pl.state_default ?? 50);
    });

    canSetUp = $derived.by(() => {
        if (!this.me || this.plAt === -Infinity) return false;
        const pl = this.powerLevels;
        return this.level(this.me) >= (pl.events?.["m.room.power_levels"] ?? pl.state_default ?? 50);
    });

    // ---------------------------------------------------------------- start

    async start(): Promise<void> {
        (globalThis as { __fahrplan?: () => unknown }).__fahrplan = () => ({
            phase: this.phase,
            me: this.me,
            mine: [...this.mine],
            people: this.people.map((p) => ({ user: p.user, talks: [...p.talks], via: p.via })),
            live: this.live,
            talks: this.schedule?.talks.length ?? 0,
        });
        this.theme = initialTheme(this.params);
        const fixedNow = this.params.get("now");
        if (fixedNow && Number.isFinite(Date.parse(fixedNow))) {
            const offset = Date.parse(fixedNow) - Date.now();
            this.now = Date.now() + offset;
            setInterval(() => (this.now = Date.now() + offset), 30_000);
        } else {
            setInterval(() => (this.now = Date.now()), 30_000);
        }
        const v = this.params.get("view");
        if (v === "now" || v === "day" || v === "mine" || v === "room") this.view = v;

        const unset = (x: string | null) => (x && !x.startsWith("$") ? x : null);
        this.me = unset(this.params.get("matrix_user_id")) ?? unset(this.params.get("userId")) ?? load<string>("me", "");

        // Schedule: the bundled snapshot at once, the live one when it answers.
        const snapshot = import("./data/schedule.json").then((m) => this.setSchedule(m.default as unknown as RawSchedule, false));
        void snapshot.then(() => this.refresh());
        setInterval(() => void this.refresh(), REFRESH_MS);

        const conn = await connect(this.params, {
            onState: (events) => this.take(events as unknown as RoomEvent[]),
            onEvent: (event) => this.take([event as unknown as RoomEvent]),
            onTheme: (name) => (this.theme = name.startsWith("dark") ? "dark" : "light"),
        });
        await snapshot.catch(() => undefined);

        if (!conn) {
            this.phase = "demo";
            this.me ||= "@you:example.org";
            this.canReadRoom = true;
            for (const [u, n] of DEMO_NAMES) this.names.set(u, n);
            if (this.schedule) this.picks.add(demoPicks(this.schedule, CONFERENCE));
            this.picksVersion = this.picks.version;
            this.mirrorMine(Date.now());
            return;
        }
        this.api = conn.api;
        const has = (c: string) => conn.approved.includes(c as Capability);
        this.canReadRoom = SHARING.some(has);
        this.canSend = conn.approved.some((c) => c.includes(`send.event:${FAV_TYPE}`) || c.includes(`send.state_event:${FAV_TYPE}`));
        this.canPost = conn.approved.some((c) => c.endsWith("send.event:m.room.message#m.text"));
        if (!this.canReadRoom && !this.canSend) {
            this.phase = "local";
            return;
        }

        const readState = (type: string) => conn.api.readStateEvents(type).catch(() => []);
        this.take((await readState("m.room.member")) as unknown as RoomEvent[]);
        this.take((await readState("m.room.power_levels")) as unknown as RoomEvent[]);
        this.take((await readState(FAV_TYPE)) as unknown as RoomEvent[]);
        // Timeline copies: the Player answers from /messages (≤1000), Element from what it has loaded.
        this.take((await conn.api.readRoomEvents(FAV_TYPE, 1000).catch(() => [])) as unknown as RoomEvent[]);
        this.phase = "ready";
        this.adoptMine();
        // Local stars from before the widget could write (or from another session) go out now.
        if (this.share && this.mine.size && !this.roomHasMine()) this.schedulePublish(0);
    }

    private setSchedule(raw: RawSchedule, live: boolean): void {
        const s = parseSchedule(raw);
        if (!s.talks.length) throw new Error("the schedule has no talks");
        const first = !this.schedule;
        this.schedule = s;
        this.live = live;
        if (first) this.day = currentDay(s, this.now);
    }

    /** Fetches the live Fahrplan; keeps the current one on any failure. */
    async refresh(): Promise<void> {
        try {
            const res = await fetch(LIVE_URL, { cache: "no-cache", credentials: "omit", referrerPolicy: "no-referrer" });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            this.setSchedule((await res.json()) as RawSchedule, true);
            this.loadError = "";
        } catch (e) {
            this.loadError = `Live schedule not reachable (${(e as Error).message}); showing the copy built into the widget.`;
        }
    }

    // ---------------------------------------------------------------- room events

    private take(events: RoomEvent[]): void {
        for (const e of events) {
            if (!e || typeof e !== "object") continue;
            if (!this.me && e.sender && this.sentIds.has(e.event_id)) {
                this.me = e.sender;
                save("me", e.sender);
            }
            if (e.type === "m.room.member" && e.state_key) {
                const seen = this.namesAt.get(e.state_key) ?? -Infinity;
                if (e.origin_server_ts >= seen) {
                    this.namesAt.set(e.state_key, e.origin_server_ts);
                    const n = e.content?.displayname;
                    const next = new Map(this.names);
                    if (typeof n === "string" && n.trim()) next.set(e.state_key, n.trim());
                    else next.delete(e.state_key);
                    this.names = next;
                }
            }
            if (e.type === "m.room.power_levels" && e.state_key === "" && e.origin_server_ts >= this.plAt) {
                this.plAt = e.origin_server_ts;
                this.powerLevels = e.content as PowerLevels;
            }
        }
        if (this.picks.add(events)) {
            this.picksVersion = this.picks.version;
            if (this.phase === "ready") this.adoptMine();
        }
    }

    private roomHasMine(): boolean {
        return !!this.me && this.picks.people.has(this.me);
    }

    /** My list in the room is newer than this browser's (another device): take it. */
    private adoptMine(): void {
        if (!this.me || this.pending) return;
        const p = this.picks.people.get(this.me);
        if (!p || p.at <= this.mineAt) return;
        // An empty list in the room while I keep mine private is not a reason to drop local stars.
        if (!this.share && p.talks.size === 0) return;
        this.mine = new Set(p.talks);
        this.mineAt = p.at;
        save("mine", [...this.mine]);
        save("mineAt", this.mineAt);
    }

    displayName(user: string): string {
        return this.names.get(user) ?? user.replace(/^@/, "").split(":")[0];
    }

    // ---------------------------------------------------------------- actions

    isMine(id: string): boolean {
        return this.mine.has(id);
    }

    toggle(id: string): void {
        const next = new Set(this.mine);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        this.mine = next;
        this.mineAt = Date.now();
        save("mine", [...next]);
        save("mineAt", this.mineAt);
        this.mirrorMine(this.mineAt);
        this.schedulePublish();
    }

    setShare(on: boolean): void {
        this.share = on;
        save("share", on);
        this.mineAt = Date.now();
        save("mineAt", this.mineAt);
        this.mirrorMine(this.mineAt);
        this.schedulePublish(0);
    }

    /** Show my own change in the room views at once. */
    private mirrorMine(at: number): void {
        if (!this.me) return;
        this.picks.setMine(this.me, this.share ? this.mine : [], at, this.picks.people.get(this.me)?.via ?? "timeline");
        this.picksVersion = this.picks.version;
    }

    private schedulePublish(delay = PUBLISH_DELAY_MS): void {
        if (this.phase === "demo" || this.phase === "local" || !this.api || !this.canSend) return;
        this.pending = true;
        if (this.publishTimer) clearTimeout(this.publishTimer);
        this.publishTimer = setTimeout(() => void this.publish(), delay);
    }

    /** Writes my whole list to the room: state when allowed, a timeline event otherwise. */
    async publish(): Promise<void> {
        const api = this.api;
        if (!api) return;
        if (this.publishing) {
            this.schedulePublish();
            return;
        }
        this.publishing = true;
        this.pending = false;
        const content = favContent(CONFERENCE, this.share ? this.mine : [], this.mineAt || Date.now());
        try {
            if (this.canWriteState) {
                try {
                    const r = await api.sendStateEvent(FAV_TYPE, this.me, content as unknown as Record<string, unknown>);
                    if (r.event_id) this.sentIds.add(r.event_id);
                    this.picks.setMine(this.me, content.talks, content.updated!, "state");
                    this.picksVersion = this.picks.version;
                    this.error = "";
                    return;
                } catch {
                    /* fall through to the timeline route */
                }
            }
            const r = await api.sendRoomEvent(FAV_TYPE, content as unknown as Record<string, unknown>);
            if (r.event_id) this.sentIds.add(r.event_id);
            if (this.me) {
                this.picks.setMine(this.me, content.talks, content.updated!, "timeline");
                this.picksVersion = this.picks.version;
            }
            this.error = "";
        } catch (e) {
            this.pending = true;
            this.error = `Could not share your favourites: ${(e as Error).message}`;
        } finally {
            this.publishing = false;
        }
    }

    /** "Post my picks": a readable message for people without the widget. */
    async postPicks(): Promise<void> {
        const s = this.schedule;
        if (!s || !this.myTalks.length) return;
        const msg = picksMessage(s, this.myTalks, this.now);
        if (this.phase === "demo" || !this.api) {
            this.notice = "Demo: this would post your list to the room.";
            return;
        }
        try {
            await this.api.sendRoomEvent("m.room.message", msg);
            this.notice = "Posted your picks to the room.";
            this.error = "";
        } catch (e) {
            this.error = `Could not post: ${(e as Error).message}`;
        }
    }

    /** Lets every member write the durable copy: the one change to room settings this widget makes. */
    async setUpRoom(): Promise<void> {
        const api = this.api;
        if (!api) return;
        try {
            const approved = new Promise<boolean>((resolve) => {
                const timer = setTimeout(() => resolve(false), 120_000);
                api.once("action:notify_capabilities", (ev: CustomEvent<{ data: { approved?: string[] } }>) => {
                    clearTimeout(timer);
                    resolve(!!ev.detail.data.approved?.includes(SETUP_CAPABILITY));
                });
            });
            // MSC2974: Element asks the user once more; the Player cannot renegotiate.
            api.requestCapabilities([SETUP_CAPABILITY]);
            await api.updateRequestedCapabilities();
            if (!(await approved)) throw new Error("the client did not allow changing room permissions");
            const pl = this.powerLevels;
            const content = { ...pl, events: { ...pl.events, [FAV_TYPE]: pl.users_default ?? 0 } };
            await api.sendStateEvent("m.room.power_levels", "", content as unknown as Record<string, unknown>);
            this.powerLevels = content;
            this.notice = "Done: everyone's favourites now stay visible to the whole room.";
            this.error = "";
            this.schedulePublish(0);
        } catch (e) {
            this.error = `Setting up the room failed: ${(e as Error).message}`;
        }
    }

    setView(v: View): void {
        this.view = v;
        this.open = null;
        save("view", v);
    }
}
