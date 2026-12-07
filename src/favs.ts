/*
 * Everyone's favourites in the room.
 *
 * Each person's list is one event of FAV_TYPE whose content is the whole list:
 * the newest one per sender wins. It travels two ways:
 *
 *   - as room state with state_key = the sender's user id, when the person may
 *     send it (the room was set up, or they are a moderator). The spec rejects
 *     a state key starting with "@" that is not the sender, so nobody can
 *     overwrite another person's list. Durable: every viewer sees it.
 *   - as a timeline event otherwise: any member may send it, it is encrypted in
 *     an E2EE room, but others see it only while it is in recent history.
 */

export const FAV_TYPE = "de.minagawa.fahrplan.favourites";
export const MAX_TALKS = 500;

export interface FavContent {
    conference: string;
    talks: string[];
    /** Sender's clock when the list was written: orders a timeline copy against a state copy. */
    updated?: number;
}

export interface RoomEvent {
    type: string;
    sender: string;
    event_id: string;
    origin_server_ts: number;
    state_key?: string;
    content: Record<string, unknown>;
    room_id?: string;
}

export interface PersonPicks {
    user: string;
    talks: Set<string>;
    at: number;
    via: "state" | "timeline";
}

export function parseFav(content: Record<string, unknown>, conference: string): string[] | null {
    if (!content || content.conference !== conference || !Array.isArray(content.talks)) return null;
    return [...new Set(content.talks.filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 64))].slice(0, MAX_TALKS);
}

/** When the list was written: the sender's own stamp if plausible, else the server's. */
function writtenAt(e: RoomEvent): number {
    const u = e.content?.updated;
    return typeof u === "number" && Number.isFinite(u) && Math.abs(u - e.origin_server_ts) < 86_400_000 ? u : e.origin_server_ts;
}

export class RoomPicks {
    readonly people = new Map<string, PersonPicks>();
    private seen = new Set<string>();
    version = 0;

    constructor(readonly conference: string) {}

    /** Takes any events; returns whether something changed. */
    add(events: RoomEvent[]): boolean {
        let changed = false;
        for (const e of events) {
            if (e?.type !== FAV_TYPE || !e.sender) continue;
            const isState = typeof e.state_key === "string";
            // Only the person's own list counts, whatever a server let through.
            if (isState && e.state_key !== e.sender) continue;
            if (e.event_id && this.seen.has(e.event_id)) continue;
            if (e.event_id) this.seen.add(e.event_id);
            const talks = parseFav(e.content, this.conference);
            if (!talks) continue;
            const at = writtenAt(e);
            const prev = this.people.get(e.sender);
            if (prev && prev.at > at) continue;
            this.people.set(e.sender, { user: e.sender, talks: new Set(talks), at, via: isState ? "state" : "timeline" });
            changed = true;
        }
        if (changed) this.version++;
        return changed;
    }

    /** Puts my own list in directly (before the echo arrives). */
    setMine(user: string, talks: Iterable<string>, at: number, via: "state" | "timeline"): void {
        this.people.set(user, { user, talks: new Set(talks), at, via });
        this.version++;
    }

    /** talk id → the users who starred it (people with an empty list drop out). */
    byTalk(): Map<string, string[]> {
        const m = new Map<string, string[]>();
        for (const p of this.people.values()) {
            for (const t of p.talks) {
                const list = m.get(t);
                if (list) list.push(p.user);
                else m.set(t, [p.user]);
            }
        }
        return m;
    }

    /** People who share at least one pick, most picks first. */
    sharing(): PersonPicks[] {
        return [...this.people.values()].filter((p) => p.talks.size > 0).sort((a, b) => b.talks.size - a.talks.size || a.user.localeCompare(b.user));
    }
}

export function favContent(conference: string, talks: Iterable<string>, now = Date.now()): FavContent {
    return { conference, talks: [...talks].slice(0, MAX_TALKS), updated: now };
}
