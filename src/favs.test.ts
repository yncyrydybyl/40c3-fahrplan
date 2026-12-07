import { describe, expect, it } from "vitest";
import { FAV_TYPE, RoomPicks, parseFav, type RoomEvent } from "./favs";

let n = 0;
const fav = (sender: string, talks: unknown, opts: Partial<RoomEvent> & { conference?: string; updated?: number } = {}): RoomEvent => ({
    type: FAV_TYPE,
    sender,
    event_id: `$e${++n}`,
    origin_server_ts: opts.origin_server_ts ?? 1000 + n,
    content: { conference: opts.conference ?? "40c3", talks, ...(opts.updated ? { updated: opts.updated } : {}) },
    ...(opts.state_key !== undefined ? { state_key: opts.state_key } : {}),
});

describe("parseFav", () => {
    it("keeps unique string ids of this conference only", () => {
        expect(parseFav({ conference: "40c3", talks: ["a", "a", 3, "", "b"] }, "40c3")).toEqual(["a", "b"]);
        expect(parseFav({ conference: "39c3", talks: ["a"] }, "40c3")).toBeNull();
        expect(parseFav({ conference: "40c3", talks: "a" }, "40c3")).toBeNull();
    });
});

describe("RoomPicks", () => {
    it("newest list per person wins, from state or timeline", () => {
        const p = new RoomPicks("40c3");
        p.add([fav("@a:x", ["t1"], { state_key: "@a:x", origin_server_ts: 10 })]);
        p.add([fav("@a:x", ["t2"], { origin_server_ts: 20 })]);
        expect([...p.people.get("@a:x")!.talks]).toEqual(["t2"]);
        // An older copy arriving later (history read after live) does not win.
        p.add([fav("@a:x", ["t3"], { state_key: "@a:x", origin_server_ts: 5 })]);
        expect([...p.people.get("@a:x")!.talks]).toEqual(["t2"]);
    });

    it("ignores someone else's list under my state key", () => {
        const p = new RoomPicks("40c3");
        p.add([fav("@mallory:x", ["evil"], { state_key: "@a:x" })]);
        expect(p.people.size).toBe(0);
    });

    it("counts who starred what, and drops empty lists from sharing", () => {
        const p = new RoomPicks("40c3");
        p.add([fav("@a:x", ["t1", "t2"]), fav("@b:x", ["t2"]), fav("@c:x", [])]);
        expect(p.byTalk().get("t2")).toEqual(["@a:x", "@b:x"]);
        expect(p.sharing().map((x) => x.user)).toEqual(["@a:x", "@b:x"]);
    });

    it("orders by the sender's stamp when it is plausible", () => {
        const p = new RoomPicks("40c3");
        p.add([fav("@a:x", ["new"], { origin_server_ts: 100_000, updated: 100_500 })]);
        p.add([fav("@a:x", ["old"], { state_key: "@a:x", origin_server_ts: 100_200, updated: 100_100 })]);
        expect([...p.people.get("@a:x")!.talks]).toEqual(["new"]);
    });
});
