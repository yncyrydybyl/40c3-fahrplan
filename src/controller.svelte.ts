import { CONFIG_TYPE, SELECTION_TYPE, creation, favorites, levelOf, marker, neededFor, type Creation, type PowerLevels, type RoomEvent } from "./room";
import { currentDay, parseSchedule, type RawSchedule, type Schedule, type Talk } from "./schedule";
import { connectRoom, type Room } from "./widget";
import { initialTheme, readParams } from "./params";
import { demoPicks, DEMO_NAMES } from "./demo";
import { picksMessage } from "./message";

export const LIVE_URL = "https://api.events.ccc.de/congress/2026/schedule.json";
const REFRESH_MS = 15 * 60_000;
const PUBLISH_DELAY_MS = 1200;
const KEY = (k: string) => `de.minagawa.fahrplan.40c3.${k}`;

export type View = "now" | "day" | "mine" | "room" | "about";
export type Phase = "loading" | "demo" | "ready" | "local";

export interface PersonPicks {
    user: string;
    talks: Set<string>;
    at: number;
}

/** Stored values may have been tampered with (same-origin store apps): keep strings only. */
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
    live = $state(false);
    loadError = $state("");
    fetchedAt = $state(0);
    refreshing = $state(false);
    now = $state(Date.now());

    view = $state<View>(load<View>("view", "now"));
    day = $state(1);
    query = $state("");
    track = $state("");
    onlyPicked = $state(false);
    open = $state<string | null>(null);
    person = $state<string | null>(null);

    /** My stars: kept in this browser, mirrored into the room as my selection. */
    mine = $state(new Set<string>(strings(load<unknown>("mine", []))));
    mineAt = load<number>("mineAt", 0);
    share = $state(load<boolean>("share", true));

    me = $state("");
    names = $state(new Map<string, string>());
    powerLevels = $state.raw<PowerLevels | null>(null);
    created = $state.raw<Creation | null>(null);
    configured = $state(false); // the room carries CONFIG_TYPE
    /** Everyone's selection: user → talks, newest state event wins. */
    lists = $state.raw(new Map<string, PersonPicks>());

    room: Room | null = null;
    canRead = $state(false);
    canWriteGranted = $state(false);
    canPost = $state(false);
    publishing = $state(false);
    pending = $state(false);
    notice = $state("");
    error = $state("");

    confirmingSetup = $state(false);
    lastSetup = $state<{ before: number | null } | null>(null);

    private sent: string[] = []; // markers of lists I wrote, until they come back
    private publishTimer: ReturnType<typeof setTimeout> | null = null;

    // ---------------------------------------------------------------- derived

    people = $derived([...this.lists.values()].filter((p) => p.talks.size > 0).sort((a, b) => b.talks.size - a.talks.size || a.user.localeCompare(b.user)));

    byTalk = $derived.by(() => {
        const m = new Map<string, string[]>();
        for (const p of this.people) for (const t of p.talks) m.set(t, [...(m.get(t) ?? []), p.user]);
        return m;
    });

    myTalks = $derived.by(() => {
        const s = this.schedule;
        return s ? [...this.mine].map((id) => s.byId.get(id)).filter((t): t is Talk => !!t).sort((a, b) => a.start - b.start) : [];
    });

    gone = $derived(this.schedule ? [...this.mine].filter((id) => !this.schedule!.byId.has(id)).length : 0);

    private level(user: string): number {
        return levelOf(this.powerLevels ?? {}, this.created, user);
    }

    /** May I write my selection? Unknown power levels: try, the server decides. */
    canWrite = $derived(!!this.me && this.canWriteGranted && (!this.powerLevels || this.level(this.me) >= neededFor(this.powerLevels, SELECTION_TYPE)));

    /** Is the room set up, i.e. may an ordinary member share? */
    membersCanShare = $derived(!this.powerLevels || (this.powerLevels.users_default ?? 0) >= neededFor(this.powerLevels, SELECTION_TYPE));

    canSetUp = $derived.by(() => {
        const pl = this.powerLevels;
        if (!this.me || !pl) return false;
        const mine = this.level(this.me);
        return mine >= neededFor(pl, "m.room.power_levels") && (this.configured || mine >= neededFor(pl, CONFIG_TYPE));
    });

    roomLetsMePost = $derived(!this.me || !this.powerLevels || this.level(this.me) >= (this.powerLevels.events?.["m.room.message"] ?? this.powerLevels.events_default ?? 0));

    setupPreview = $derived.by(() => {
        const pl = this.powerLevels ?? {};
        return { type: SELECTION_TYPE, now: neededFor(pl, SELECTION_TYPE), after: pl.users_default ?? 0, config: !this.configured };
    });

    // ---------------------------------------------------------------- start

    async start(): Promise<void> {
        (globalThis as { __fahrplan?: () => unknown }).__fahrplan = () => ({
            phase: this.phase,
            me: this.me,
            mine: [...this.mine],
            people: this.people.map((p) => ({ user: p.user, talks: [...p.talks] })),
            live: this.live,
            talks: this.schedule?.talks.length ?? 0,
        });
        this.theme = initialTheme(this.params);
        const fixedNow = Date.parse(this.params.get("now") ?? "");
        const offset = Number.isFinite(fixedNow) ? fixedNow - Date.now() : 0;
        this.now = Date.now() + offset;
        setInterval(() => (this.now = Date.now() + offset), 30_000);
        const v = this.params.get("view");
        if (v === "now" || v === "day" || v === "mine" || v === "room" || v === "about") this.view = v;

        // Schedule: the bundled snapshot at once, the live one when it answers.
        const snapshot = import("./data/schedule.json").then((m) => this.setSchedule(m.default as unknown as RawSchedule, false));
        void snapshot.then(() => this.refresh());
        setInterval(() => void this.refresh(), REFRESH_MS);

        const room = await connectRoom(this.params, (e) => this.take(e), (t) => (this.theme = t)).catch((e) => {
            this.error = `Could not connect to the client: ${(e as Error).message}`;
            return null;
        });
        await snapshot.catch(() => undefined);
        const unset = (x: string | null) => (x && !x.startsWith("$") ? x : null);
        const me = room?.me ?? unset(this.params.get("userId"));
        if (me) this.becomeAccount(me);

        if (!room) {
            this.phase = this.error ? "local" : "demo";
            if (this.phase === "local") return;
            this.me ||= "@you:example.org";
            this.canRead = true;
            this.names = new Map(DEMO_NAMES);
            if (this.schedule) this.take(demoPicks(this.schedule));
            this.mirrorMine();
            return;
        }
        this.room = room;
        this.canRead = room.can.read;
        this.canWriteGranted = room.can.write;
        this.canPost = room.can.post;
        if (!this.canRead && !this.canWriteGranted) {
            this.phase = "local";
            return;
        }
        for (const type of ["m.room.create", "m.room.power_levels", "m.room.member", CONFIG_TYPE, SELECTION_TYPE]) this.take(await room.readState(type));
        this.phase = "ready";
        this.reconcile();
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

    // ---------------------------------------------------------------- room state

    private take(events: RoomEvent[]): void {
        let lists: Map<string, PersonPicks> | null = null;
        for (const e of events) {
            if (!e || typeof e !== "object" || typeof e.state_key !== "string" || typeof e.origin_server_ts !== "number") continue;
            switch (e.type) {
                case "m.room.member": {
                    const n = e.content?.displayname;
                    const next = new Map(this.names);
                    if (typeof n === "string" && n.trim()) next.set(e.state_key, n.trim());
                    else next.delete(e.state_key);
                    this.names = next;
                    break;
                }
                case "m.room.power_levels":
                    if (e.state_key !== "") break;
                    this.powerLevels = e.content as PowerLevels;
                    // An admin may just have let members share: send what waited.
                    if (this.pending && this.phase === "ready") this.schedulePublish(0);
                    break;
                case "m.room.create":
                    if (e.state_key === "") this.created = creation(e);
                    break;
                case CONFIG_TYPE:
                    if (e.state_key === "") this.configured = Object.keys(e.content ?? {}).length > 0;
                    break;
                case SELECTION_TYPE: {
                    // Only the person's own list counts, whatever a server let through.
                    if (e.state_key !== e.sender) break;
                    const talks = favorites(e.content) ?? [];
                    lists ??= new Map(this.lists);
                    const prev = lists.get(e.sender);
                    if (prev && prev.at > e.origin_server_ts) break;
                    lists.set(e.sender, { user: e.sender, talks: new Set(talks), at: e.origin_server_ts });
                    if (e.sender === this.me && this.phase === "ready") this.fromRoom(talks, e.origin_server_ts);
                    break;
                }
            }
        }
        if (lists) this.lists = lists;
    }

    /** My selection arrived from the room: my own echo, or a change from another device or app. */
    private fromRoom(talks: string[], at: number): void {
        const i = this.sent.indexOf(marker(talks));
        if (i >= 0) {
            this.sent.splice(0, i + 1);
            return;
        }
        if (this.pending || this.publishing || at <= this.mineAt) return;
        if (!this.share && talks.length === 0) return; // my empty list while private: keep local stars
        this.setMine(new Set(talks), at);
    }

    /** After the first read: whichever of room and browser is newer wins. */
    private reconcile(): void {
        const p = this.me ? this.lists.get(this.me) : undefined;
        const local = this.share ? this.mine : new Set<string>();
        if (p && p.at > this.mineAt) {
            if (this.share || p.talks.size) this.setMine(p.talks, p.at);
        } else if (marker(p?.talks ?? []) !== marker(local) && (p || local.size)) {
            this.schedulePublish(0);
        }
    }

    private setMine(talks: Set<string>, at: number): void {
        this.mine = new Set(talks);
        this.mineAt = at;
        save("mine", [...talks]);
        save("mineAt", at);
    }

    /** Stars belong to a Matrix account: another account in this browser gets its own list. */
    private becomeAccount(user: string): void {
        const last = load<string>("me", "");
        if (last && last !== user) {
            save(`mine@${last}`, [...this.mine]);
            save(`mineAt@${last}`, this.mineAt);
            this.setMine(new Set(strings(load<unknown>(`mine@${user}`, []))), load<number>(`mineAt@${user}`, 0));
        }
        this.me = user;
        save("me", user);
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
        if (!next.delete(id)) next.add(id);
        this.setMine(next, Date.now());
        this.mirrorMine();
        this.schedulePublish();
    }

    setShare(on: boolean): void {
        this.share = on;
        save("share", on);
        this.setMine(this.mine, Date.now());
        this.mirrorMine();
        this.schedulePublish(0);
    }

    /** Show my own change in the room views at once. */
    private mirrorMine(): void {
        if (!this.me) return;
        this.lists = new Map(this.lists).set(this.me, { user: this.me, talks: new Set(this.share ? this.mine : []), at: this.mineAt });
    }

    private schedulePublish(delay = PUBLISH_DELAY_MS): void {
        if (this.phase !== "ready" || !this.room || !this.canWriteGranted) return;
        this.pending = true;
        if (this.publishTimer) clearTimeout(this.publishTimer);
        this.publishTimer = setTimeout(() => void this.publish(), delay);
    }

    /** Writes my whole list as my selection. Not allowed yet: it waits, and the banner says why. */
    async publish(): Promise<void> {
        const room = this.room;
        if (!room) return;
        if (this.publishing) return this.schedulePublish();
        if (!this.canWrite) {
            this.pending = true;
            return;
        }
        this.publishing = true;
        this.pending = false;
        const talks = this.share ? [...this.mine] : [];
        try {
            this.sent.push(marker(talks));
            await room.sendState(SELECTION_TYPE, this.me, { favorites: talks });
            this.mirrorMine();
            this.error = "";
        } catch (e) {
            this.pending = true;
            this.error = `Could not share your picks: ${(e as Error).message}`;
        } finally {
            this.publishing = false;
        }
    }

    /** "Post my picks": a readable message for people without the widget. */
    async postPicks(): Promise<void> {
        const s = this.schedule;
        if (!s || !this.myTalks.length) return;
        if (!this.room) {
            this.notice = "Demo: this would post your list to the room.";
            return;
        }
        try {
            await this.room.sendMessage(picksMessage(s, this.myTalks, this.now));
            this.notice = "Posted your picks to the room.";
            this.error = "";
        } catch (e) {
            this.error = `Could not post: ${(e as Error).message}`;
        }
    }

    /** Fresh power levels straight from the room, for read-modify-write. */
    private async freshPowerLevels(): Promise<PowerLevels> {
        const fresh = (await this.room!.readState("m.room.power_levels")).find((e) => e.state_key === "");
        return (fresh?.content as PowerLevels | undefined) ?? this.powerLevels ?? {};
    }

    /** Lets every member share: one power level, plus the marker other apps find the room by. */
    async setUpRoom(): Promise<void> {
        const room = this.room;
        if (!room) return;
        try {
            if (!(await room.requestSetup())) throw new Error("the client did not allow changing room permissions");
            const pl = await this.freshPowerLevels();
            const before = pl.events?.[SELECTION_TYPE] ?? null;
            const after = pl.users_default ?? 0;
            if (neededFor(pl, SELECTION_TYPE) > after) {
                const content = { ...pl, events: { ...pl.events, [SELECTION_TYPE]: after } };
                await room.sendState("m.room.power_levels", "", content as Record<string, unknown>);
                this.powerLevels = content;
                this.lastSetup = { before };
            }
            if (!this.configured) {
                await room.sendState(CONFIG_TYPE, "", { schedule_url: LIVE_URL });
                this.configured = true;
            }
            this.confirmingSetup = false;
            this.notice = `Done: members may now share their picks (${SELECTION_TYPE} at level ${after}). Nothing else changed.`;
            this.error = "";
            if (this.pending) this.schedulePublish(0);
        } catch (e) {
            this.error = `Setting up the room failed: ${(e as Error).message}`;
        }
    }

    /** Puts the one power level back as it was (same read-modify-write). */
    async undoSetup(): Promise<void> {
        const room = this.room;
        const last = this.lastSetup;
        if (!room || !last) return;
        try {
            const pl = await this.freshPowerLevels();
            const events = { ...pl.events };
            if (last.before === null) delete events[SELECTION_TYPE];
            else events[SELECTION_TYPE] = last.before;
            const content = { ...pl, events };
            await room.sendState("m.room.power_levels", "", content as Record<string, unknown>);
            this.powerLevels = content;
            this.lastSetup = null;
            this.notice = `Undone: ${SELECTION_TYPE} is back to ${last.before === null ? "the room's default level" : `level ${last.before}`}.`;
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
