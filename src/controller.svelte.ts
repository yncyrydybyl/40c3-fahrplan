import { FAV_TYPE, RoomPicks, favContent, type RoomEvent } from "./favs";
import { currentDay, parseSchedule, type RawSchedule, type Schedule, type Talk } from "./schedule";
import { connectBridge, type Bridge, type Protocol } from "./bridge";
import { initialTheme, readParams } from "./params";
import { demoPicks, DEMO_NAMES } from "./demo";
import { picksMessage } from "./message";

/** Where this widget is served; its own widget event must point at one of these. */
const OUR_ORIGINS = ["https://40c3-widget.datanauten.de/", "https://marcade.store/apps/de.minagawa.40c3-fahrplan/"];
function isOurWidget(content: Record<string, unknown>): boolean {
    const url = content.url;
    if (typeof url !== "string") return false;
    try {
        const u = new URL(url);
        return OUR_ORIGINS.some((o) => (u.origin + u.pathname).startsWith(o));
    } catch {
        return false;
    }
}

export const CONFERENCE = "40c3";
export const LIVE_URL = "https://api.events.ccc.de/congress/2026/schedule.json";
const REFRESH_MS = 15 * 60_000;
const PUBLISH_DELAY_MS = 1200;
/** What the widget calls itself in the room's widget list (see fixIdentity). */
export const WIDGET_NAME = "40C3 Fahrplan";
/** Element's widget state type (kept here so the main chunk does not load matrix-widget-api). */
const WIDGETS_TYPE = "im.vector.modular.widgets";

const KEY = (k: string) => `de.minagawa.fahrplan.${CONFERENCE}.${k}`;

interface PowerLevels {
    users?: Record<string, number>;
    users_default?: number;
    events?: Record<string, number>;
    state_default?: number;
    events_default?: number;
}

export type View = "now" | "day" | "mine" | "room" | "about";
export type Phase = "loading" | "demo" | "ready" | "local";

/** Stored lists may have been tampered with (same-origin store apps): keep strings only. */
function strings(v: unknown): string[] {
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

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
    mine = $state(new Set<string>(strings(load<unknown>("mine", []))));
    mineAt = load<number>("mineAt", 0);
    share = $state(load<boolean>("share", true));

    me = $state("");
    names = $state(new Map<string, string>());
    private namesAt = new Map<string, number>();
    powerLevels = $state.raw<PowerLevels>({});
    private plAt = -Infinity;
    picks = new RoomPicks(CONFERENCE);
    picksVersion = $state(0);

    bridge: Bridge | null = null;
    protocol = $state<Protocol | null>(null);
    history = $state<"reading" | "done" | "partial" | null>(null);
    canWriteStateGranted = $state(false);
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
        if (!this.me || !this.canWriteStateGranted) return false;
        const pl = this.powerLevels;
        if (this.plAt === -Infinity) return false; // unknown: the timeline route always works
        return this.level(this.me) >= (pl.events?.[FAV_TYPE] ?? pl.state_default ?? 50);
    });

    /**
     * Does the room let me send a favourites event at all? A moderated room (events_default above
     * my level) refuses it on the server; no widget can get past that. Unknown power levels: yes.
     */
    roomLetsMeShare = $derived.by(() => {
        if (!this.me || this.plAt === -Infinity) return true;
        const pl = this.powerLevels;
        const mine = this.level(this.me);
        const timeline = mine >= (pl.events?.[FAV_TYPE] ?? pl.events_default ?? 0);
        const state = mine >= (pl.events?.[FAV_TYPE] ?? pl.state_default ?? 50);
        return timeline || state;
    });

    /** Does the room let me post a chat message? */
    roomLetsMePost = $derived.by(() => {
        if (!this.me || this.plAt === -Infinity) return true;
        const pl = this.powerLevels;
        return this.level(this.me) >= (pl.events?.["m.room.message"] ?? pl.events_default ?? 0);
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
        if (v === "now" || v === "day" || v === "mine" || v === "room" || v === "about") this.view = v;

        const unset = (x: string | null) => (x && !x.startsWith("$") ? x : null);
        const urlMe = unset(this.params.get("matrix_user_id")) ?? unset(this.params.get("userId"));
        if (urlMe) this.becomeAccount(urlMe);
        else this.me = load<string>("me", "");

        // Schedule: the bundled snapshot at once, the live one when it answers.
        const snapshot = import("./data/schedule.json").then((m) => this.setSchedule(m.default as unknown as RawSchedule, false));
        void snapshot.then(() => this.refresh());
        setInterval(() => void this.refresh(), REFRESH_MS);

        const bridge = await connectBridge(this.params, {
            onEvents: (events) => this.take(events),
            onTheme: (theme) => (this.theme = theme),
            onHistory: (status) => (this.history = status),
        }).catch((e) => {
            this.error = `Could not connect to the client: ${(e as Error).message}`;
            return null;
        });
        await snapshot.catch(() => undefined);

        if (!bridge) {
            if (this.error) {
                this.phase = "local";
                return;
            }
            this.phase = "demo";
            this.me ||= "@you:example.org";
            this.canReadRoom = true;
            for (const [u, n] of DEMO_NAMES) this.names.set(u, n);
            if (this.schedule) this.picks.add(demoPicks(this.schedule, CONFERENCE));
            this.picksVersion = this.picks.version;
            this.mirrorMine(Date.now());
            return;
        }
        this.bridge = bridge;
        this.protocol = bridge.protocol;
        if (bridge.me) {
            this.becomeAccount(bridge.me);
        }
        this.syncGrants();
        if (!this.canReadRoom && !this.canSend) {
            this.phase = "local";
            return;
        }
        await bridge.start();
        this.phase = "ready";
        this.adoptMine();
        // Local stars from before the widget could write (or from another session) go out now.
        if (this.share && this.mine.size && !this.roomHasMine()) this.schedulePublish(this.history === "reading" ? 3000 : 0);
        void this.fixIdentity();
    }

    /**
     * `/addwidget` leaves the widget named after its URL and without an icon. If I may change
     * the room's widgets, correct our own widget event once: name and avatar. Element asks
     * for exactly that permission; a refusal is remembered for this widget and not asked again.
     */
    async fixIdentity(): Promise<void> {
        const bridge = this.bridge;
        if (!bridge?.readSelf || !bridge.fixSelf || !this.me || this.plAt === -Infinity) return;
        const self = await bridge.readSelf();
        if (!self) return;
        const { id, content } = self;
        // Only the name triggers it (the icon comes along): an admin who refuses the upload is not
        // asked again by every other admin. And only for a widget event that points at us.
        if (content.name === WIDGET_NAME || !isOurWidget(content)) return;
        const pl = this.powerLevels;
        if (this.level(this.me) < (pl.events?.[WIDGETS_TYPE] ?? pl.state_default ?? 50)) return;
        const asked = strings(load<unknown>("fixAsked", []));
        if (asked.includes(id)) return;
        save("fixAsked", [...asked, id].slice(-20));
        try {
            const type = content.type;
            await bridge.fixSelf(
                WIDGET_NAME,
                async () => (await fetch(new URL("./avatar.png", location.href))).blob(),
                (fresh) => fresh.type === type && fresh.name !== WIDGET_NAME && isOurWidget(fresh),
            );
        } catch {
            /* best effort; the widget works under any name */
        }
    }

    private syncGrants(): void {
        const can = this.bridge?.can;
        if (!can) return;
        this.canReadRoom = can.readShared;
        this.canSend = can.sendFav;
        this.canPost = can.post;
        this.canWriteStateGranted = can.sendFavState;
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
    /** When the live Fahrplan last arrived, and whether a fetch is running (footer). */
    fetchedAt = $state(0);
    refreshing = $state(false);

    async refresh(): Promise<void> {
        if (this.refreshing) return;
        this.refreshing = true;
        try {
            const res = await fetch(LIVE_URL, { cache: "no-cache", credentials: "omit", referrerPolicy: "no-referrer" });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            this.setSchedule((await res.json()) as RawSchedule, true);
            this.loadError = "";
            this.fetchedAt = Date.now();
        } catch (e) {
            this.loadError = `Live schedule not reachable (${(e as Error).message}); showing the copy built into the widget.`;
        } finally {
            this.refreshing = false;
        }
    }

    // ---------------------------------------------------------------- room events

    private take(events: RoomEvent[]): void {
        this.syncGrants(); // MSC4412 hosts may grant or revoke at any time
        const horizon = Date.now() + 86_400_000;
        for (const e of events) {
            if (!e || typeof e !== "object") continue;
            // An event "from the future" would pin itself as the newest for good.
            if (typeof e.origin_server_ts !== "number" || e.origin_server_ts > horizon) continue;
            if (!this.me && e.sender && this.sentIds.has(e.event_id)) {
                this.becomeAccount(e.sender);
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
                // An admin may just have let members share (Set up room elsewhere): send what waited.
                if (this.pending && this.phase === "ready") this.schedulePublish(0);
            }
        }
        if (this.picks.add(events.filter((e) => e && typeof e.origin_server_ts === "number" && e.origin_server_ts <= horizon))) {
            this.picksVersion = this.picks.version;
            if (this.phase === "ready") this.adoptMine();
        }
    }

    /**
     * Stars belong to a Matrix account, not to the browser: when another account opens the
     * widget here, the previous account's list is put aside (not published into this one's rooms).
     */
    private becomeAccount(user: string): void {
        const last = load<string>("me", "");
        if (last && last !== user) {
            save(`mine@${last}`, [...this.mine]);
            save(`mineAt@${last}`, this.mineAt);
            const mine = load<unknown>(`mine@${user}`, []);
            this.mine = new Set(Array.isArray(mine) ? mine.filter((x): x is string => typeof x === "string") : []);
            this.mineAt = load<number>(`mineAt@${user}`, 0);
            save("mine", [...this.mine]);
            save("mineAt", this.mineAt);
        }
        this.me = user;
        save("me", user);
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
        const n = this.names.get(user);
        if (!n) return user.replace(/^@/, "").split(":")[0];
        // Anyone can call themselves "Ada": like Element, add the user id when names collide.
        for (const [u, other] of this.names) if (u !== user && other === n) return `${n} (${user})`;
        return n;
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
        if (this.phase === "demo" || this.phase === "local" || !this.bridge || !this.canSend) return;
        this.pending = true;
        if (this.publishTimer) clearTimeout(this.publishTimer);
        this.publishTimer = setTimeout(() => void this.publish(), delay);
    }

    /** Writes my whole list to the room: state when allowed, a timeline event otherwise. */
    async publish(): Promise<void> {
        const bridge = this.bridge;
        if (!bridge) return;
        if (this.publishing) {
            this.schedulePublish();
            return;
        }
        // Moderated room: the server would refuse it. Keep the stars local, say so in the UI, no error.
        if (!this.roomLetsMeShare) {
            this.pending = true;
            return;
        }
        this.publishing = true;
        this.pending = false;
        const content = favContent(CONFERENCE, this.share ? this.mine : [], this.mineAt || Date.now());
        try {
            if (this.canWriteState) {
                try {
                    const id = await bridge.sendState(FAV_TYPE, this.me, content as unknown as Record<string, unknown>);
                    if (id) this.sentIds.add(id);
                    this.picks.setMine(this.me, content.talks, content.updated!, "state");
                    this.picksVersion = this.picks.version;
                    this.error = "";
                    return;
                } catch {
                    /* fall through to the timeline route */
                }
            }
            const id = await bridge.sendEvent(FAV_TYPE, content as unknown as Record<string, unknown>);
            if (id) this.sentIds.add(id);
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
        if (this.phase === "demo" || !this.bridge) {
            this.notice = "Demo: this would post your list to the room.";
            return;
        }
        try {
            await this.bridge.sendEvent("m.room.message", msg);
            this.notice = "Posted your picks to the room.";
            this.error = "";
        } catch (e) {
            this.error = `Could not post: ${(e as Error).message}`;
        }
    }

    /** "Set up room" shows what it would change before doing it. */
    confirmingSetup = $state(false);
    /** After a change: the previous value, for Undo (null = there was no entry for the type). */
    lastSetup = $state<{ before: number | null } | null>(null);

    /** What "Set up room" would change, from the power levels the widget has seen. */
    setupPreview = $derived.by(() => {
        const pl = this.powerLevels;
        const explicit = pl.events?.[FAV_TYPE];
        return {
            type: FAV_TYPE,
            stateNow: explicit ?? pl.state_default ?? 50,
            eventNow: explicit ?? pl.events_default ?? 0,
            after: pl.users_default ?? 0,
        };
    });

    /** Lets every member write the durable copy: the one change to room settings this widget makes. */
    async setUpRoom(): Promise<void> {
        const bridge = this.bridge;
        if (!bridge) return;
        try {
            // Element (legacy, MSC2974) and MSC4412 hosts ask the user once more; the Player cannot.
            if (!(await bridge.requestSetup())) throw new Error("the client did not allow changing room permissions");
            // Read-modify-write on the room's current power levels, not on what we last saw,
            // and change exactly one entry.
            const fresh = (await bridge.readState?.("m.room.power_levels"))?.find((e) => e.type === "m.room.power_levels" && e.state_key === "");
            const pl = (fresh?.content as PowerLevels | undefined) ?? this.powerLevels;
            const before = pl.events?.[FAV_TYPE] ?? null;
            const content = { ...pl, events: { ...pl.events, [FAV_TYPE]: pl.users_default ?? 0 } };
            await bridge.sendState("m.room.power_levels", "", content as unknown as Record<string, unknown>);
            this.powerLevels = content;
            this.lastSetup = { before };
            this.confirmingSetup = false;
            this.notice = `Done: members may now send ${FAV_TYPE} (level ${content.events[FAV_TYPE]}), so everyone's picks stay visible to the whole room. Nothing else changed.`;
            this.error = "";
            this.schedulePublish(0);
        } catch (e) {
            this.error = `Setting up the room failed: ${(e as Error).message}`;
        }
    }

    /** Puts the one entry back as it was before "Set up room" (same read-modify-write). */
    async undoSetup(): Promise<void> {
        const bridge = this.bridge;
        const last = this.lastSetup;
        if (!bridge || !last) return;
        try {
            const fresh = (await bridge.readState?.("m.room.power_levels"))?.find((e) => e.type === "m.room.power_levels" && e.state_key === "");
            const pl = (fresh?.content as PowerLevels | undefined) ?? this.powerLevels;
            const events = { ...pl.events };
            if (last.before === null) delete events[FAV_TYPE];
            else events[FAV_TYPE] = last.before;
            const content = { ...pl, events };
            await bridge.sendState("m.room.power_levels", "", content as unknown as Record<string, unknown>);
            this.powerLevels = content;
            this.lastSetup = null;
            this.notice = `Undone: ${FAV_TYPE} is back to ${last.before === null ? "the room's default level" : `level ${last.before}`}.`;
            this.error = "";
        } catch (e) {
            this.error = `Undo failed: ${(e as Error).message}`;
        }
    }

    setView(v: View): void {
        this.view = v;
        this.open = null;
        save("view", v);
    }
}
