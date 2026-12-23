/*
 * The Fahrplan: the congress API's schedule.json (Frab/pretalx "schedule
 * export" shape) turned into a flat, sorted list of talks.
 */

export interface Person {
    public_name?: string;
    name?: string;
}

/** One event as schedule.json carries it (only the fields we read). */
export interface RawEvent {
    guid: string;
    code?: string;
    date: string; // ISO with offset: "2026-12-27T11:00:00+01:00"
    duration: string; // "00:40" or "01:30"
    end?: string;
    room: string;
    title: string;
    subtitle?: string | null;
    language?: string | null;
    track?: string | null;
    type?: string | null;
    abstract?: string | null;
    description?: string | null;
    url?: string | null;
    do_not_record?: boolean | null;
    persons?: Person[];
}

export interface RawSchedule {
    schedule: {
        version?: string;
        conference: {
            acronym: string;
            title: string;
            time_zone_name?: string;
            url?: string;
            tracks?: { name: string; color?: string; slug?: string }[];
            rooms?: { name: string; description_en?: string | null }[];
            days: { index: number; date: string; day_start: string; day_end: string; rooms: Record<string, RawEvent[]> }[];
        };
    };
}

export interface Talk {
    id: string; // guid: stable across schedule versions
    code?: string;
    title: string;
    subtitle?: string;
    start: number; // epoch ms
    end: number;
    day: number; // 1-based congress day
    room: string;
    track?: string;
    type?: string;
    language?: string;
    abstract?: string;
    description?: string;
    url?: string;
    speakers: string[];
    noRecord: boolean;
}

export interface Day {
    index: number;
    date: string; // "2026-12-27"
    start: number;
    end: number;
}

export interface Schedule {
    acronym: string;
    title: string;
    version: string;
    timeZone: string;
    url?: string;
    days: Day[];
    rooms: { name: string; where?: string }[];
    tracks: Map<string, string>; // name → colour
    talks: Talk[];
    byId: Map<string, Talk>;
}

/** "01:30" → 90 minutes. */
export function minutes(duration: string): number {
    const parts = duration.split(":").map(Number);
    if (parts.some((n) => !Number.isFinite(n))) return 0;
    // "HH:MM" or "D:HH:MM" (frab writes days for very long events)
    return parts.reduceRight((sum, n, i, all) => sum + n * [1, 60, 1440][all.length - 1 - i], 0);
}

/** Colours go into a style attribute: only plain hex, so nothing else can ride along. */
export function hexColor(c: unknown): string {
    return typeof c === "string" && /^#[0-9a-f]{3,8}$/i.test(c) ? c : "#888888";
}

/** Links to talks: https only. */
export function httpsUrl(u: unknown): string | undefined {
    if (typeof u !== "string" || !u) return undefined;
    try {
        return new URL(u).protocol === "https:" ? u : undefined;
    } catch {
        return undefined;
    }
}

export function parseSchedule(raw: RawSchedule): Schedule {
    const c = raw?.schedule?.conference;
    if (!c || !Array.isArray(c.days)) throw new Error("not a schedule.json");
    const talks: Talk[] = [];
    const seen = new Set<string>();
    for (const day of c.days) {
        for (const [room, events] of Object.entries(day.rooms ?? {})) {
            for (const e of events ?? []) {
                if (!e?.guid || seen.has(e.guid)) continue;
                const start = Date.parse(e.date);
                if (!Number.isFinite(start)) continue;
                seen.add(e.guid);
                const endFromField = e.end ? Date.parse(e.end) : NaN;
                talks.push({
                    id: e.guid,
                    code: e.code,
                    title: e.title?.trim() || "Untitled",
                    subtitle: e.subtitle?.trim() || undefined,
                    start,
                    end: Number.isFinite(endFromField) ? endFromField : start + minutes(e.duration ?? "0:0") * 60_000,
                    day: day.index,
                    room: e.room || room,
                    track: e.track || undefined,
                    type: e.type || undefined,
                    language: e.language || undefined,
                    abstract: e.abstract?.trim() || undefined,
                    description: e.description?.trim() || undefined,
                    url: httpsUrl(e.url),
                    speakers: (e.persons ?? []).map((p) => p.public_name ?? p.name ?? "").filter(Boolean),
                    noRecord: !!e.do_not_record,
                });
            }
        }
    }
    const roomOrder = (c.rooms ?? []).map((r) => r.name);
    const rank = (r: string) => (roomOrder.includes(r) ? roomOrder.indexOf(r) : roomOrder.length);
    talks.sort((a, b) => a.start - b.start || rank(a.room) - rank(b.room) || a.title.localeCompare(b.title));
    return {
        acronym: c.acronym,
        title: c.title,
        version: raw.schedule.version ?? "",
        timeZone: c.time_zone_name || "Europe/Berlin",
        url: httpsUrl(c.url),
        days: c.days
            .map((d) => ({ index: d.index, date: d.date, start: Date.parse(d.day_start), end: Date.parse(d.day_end) }))
            .sort((a, b) => a.index - b.index),
        rooms: (c.rooms ?? []).map((r) => ({ name: r.name, where: r.description_en?.trim() || undefined })),
        tracks: new Map((c.tracks ?? []).map((t) => [t.name, hexColor(t.color)])),
        talks,
        byId: new Map(talks.map((t) => [t.id, t])),
    };
}

/** Talks that overlap in time (for clash warnings among one person's picks). */
export function overlaps(a: Talk, b: Talk): boolean {
    return a.id !== b.id && a.start < b.end && b.start < a.end;
}

/** Which congress day "now" belongs to, or the nearest one. */
export function currentDay(s: Schedule, now: number): number {
    const d = s.days.find((d) => now >= d.start && now < d.end);
    if (d) return d.index;
    if (!s.days.length) return 1;
    return now < s.days[0].start ? s.days[0].index : s.days[s.days.length - 1].index;
}

/** Lower case without accents: "Zając" finds "zajac". */
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
/** Letters and digits only: "harharlinks" finds "Har-Har Links", "matrixchats" "Matrix-Chats". */
const squash = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "");

export function matches(t: Talk, query: string): boolean {
    const q = fold(query.trim());
    if (!q) return true;
    const hay = fold([t.title, t.subtitle, t.room, t.track, t.type, t.code, ...t.speakers].join(" "));
    const flat = squash(hay);
    return q.split(/\s+/).every((w) => hay.includes(w) || (squash(w) !== "" && flat.includes(squash(w))));
}

/** Time and date in the congress' time zone, whatever the viewer's is. */
export function formatter(timeZone: string) {
    const time = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false });
    const day = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short" });
    return {
        time: (ms: number) => time.format(ms),
        day: (ms: number) => day.format(ms),
    };
}
