/*
 * Demo mode (opened outside a client): a few made-up people with picks, so the
 * room views show what they do. Deterministic, so screenshots are stable.
 */
import { FAV_TYPE, type RoomEvent } from "./favs";
import type { Schedule } from "./schedule";

export const DEMO_NAMES: [string, string][] = [
    ["@ada:example.org", "Ada"],
    ["@grace:example.org", "Grace"],
    ["@linus:example.org", "Linus"],
    ["@hedy:example.org", "Hedy"],
];

/** A tiny LCG: the same picks on every load. */
function rng(seed: number) {
    let s = seed >>> 0;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

export function demoPicks(s: Schedule, conference: string): RoomEvent[] {
    const talks = s.talks.filter((t) => t.type === "Talk" || !t.type);
    const popular = talks.filter((_, i) => i % 9 === 4).map((t) => t.id); // shared by several people
    return DEMO_NAMES.map(([user], i) => {
        const r = rng(40 + i);
        const own = talks.filter(() => r() < 0.06).map((t) => t.id);
        const shared = popular.filter(() => r() < 0.55);
        return {
            type: FAV_TYPE,
            sender: user,
            state_key: user,
            event_id: `$demo-${i}`,
            origin_server_ts: 1_766_000_000_000 + i,
            content: { conference, talks: [...new Set([...shared, ...own])] },
        };
    });
}
