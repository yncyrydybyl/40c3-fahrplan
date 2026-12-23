/*
 * The room's data, in the format of bitbetter's shared conference schedule
 * (github.com/bitbetterde/matrix-shared-conference-schedule), so both apps see the same picks:
 *
 *   SELECTION_TYPE  state, state_key = the user's own id, content { favorites: [talk guid, …] }.
 *                   The spec rejects a state key starting with "@" that is not the sender, so
 *                   nobody can overwrite another person's list; we also ignore any that slipped by.
 *   CONFIG_TYPE     state, state_key "", content { schedule_url }: marks a room that shares picks.
 *
 * Sending SELECTION_TYPE needs its power level; "Set up room" lowers it to the members' default.
 */

export const SELECTION_TYPE = "de.bitbetter.conference_schedule.selection";
export const CONFIG_TYPE = "de.bitbetter.conference_schedule.config";
export const MAX_TALKS = 500;

export interface RoomEvent {
    type: string;
    sender: string;
    event_id: string;
    origin_server_ts: number;
    state_key?: string;
    content: Record<string, unknown>;
}

export interface PowerLevels {
    users?: Record<string, number>;
    users_default?: number;
    events?: Record<string, number>;
    state_default?: number;
    events_default?: number;
}

/** Who created the room, and its version: from room version 12 on, creators outrank everyone. */
export interface Creation {
    version: string;
    creators: string[];
}

export function creation(e: RoomEvent): Creation {
    const extra = e.content?.additional_creators;
    return {
        version: String(e.content?.room_version ?? "1"),
        creators: [e.sender, ...(Array.isArray(extra) ? extra.filter((x): x is string => typeof x === "string") : [])],
    };
}

/** A user's power level. Creators of a v12+ room have unlimited power and are not listed. */
export function levelOf(pl: PowerLevels, created: Creation | null, user: string): number {
    const v = Number(created?.version);
    if (created && !(v >= 1 && v <= 11) && created.creators.includes(user)) return Infinity;
    return pl.users?.[user] ?? pl.users_default ?? 0;
}

/** The level needed to send a state event of `type`. */
export const neededFor = (pl: PowerLevels, type: string): number => pl.events?.[type] ?? pl.state_default ?? 50;

/** The talk guids of a selection, or null when the content is not one. */
export function favorites(content: Record<string, unknown> | undefined): string[] | null {
    const f = content?.favorites;
    if (!Array.isArray(f)) return null;
    return [...new Set(f.filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 64))].slice(0, MAX_TALKS);
}

/** Order-free identity of a list: recognises our own writes when they come back. */
export const marker = (talks: Iterable<string>): string => JSON.stringify([...new Set(talks)].sort());
