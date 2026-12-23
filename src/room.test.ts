import { describe, expect, it } from "vitest";
import { creation, favorites, levelOf, marker, neededFor } from "./room";

const create = (version: string, sender = "@c:x", extra?: unknown) =>
    creation({ type: "m.room.create", sender, event_id: "$c", origin_server_ts: 0, state_key: "", content: { room_version: version, additional_creators: extra } });

describe("levelOf", () => {
    const pl = { users: { "@c:x": 100, "@m:x": 50 }, users_default: 0 };
    it("reads users, then users_default", () => {
        expect(levelOf(pl, null, "@m:x")).toBe(50);
        expect(levelOf(pl, null, "@nobody:x")).toBe(0);
    });
    it("gives creators of a v12 room unlimited power, also when not listed", () => {
        expect(levelOf({}, create("12"), "@c:x")).toBe(Infinity);
        expect(levelOf({}, create("12", "@c:x", ["@d:x", 7]), "@d:x")).toBe(Infinity);
        expect(levelOf({}, create("12"), "@m:x")).toBe(0);
    });
    it("leaves creators of older rooms to the power levels", () => {
        expect(levelOf({ users_default: 0 }, create("11"), "@c:x")).toBe(0);
    });
});

describe("selection content", () => {
    it("keeps unique short strings only", () => {
        expect(favorites({ favorites: ["a", "a", 3, "", "x".repeat(65), "b"] })).toEqual(["a", "b"]);
        expect(favorites({ talks: ["a"] })).toBeNull();
    });
    it("recognises the same list in any order", () => {
        expect(marker(["b", "a", "a"])).toBe(marker(["a", "b"]));
    });
    it("needs the type's level, else state_default, else 50", () => {
        expect(neededFor({ events: { t: 0 }, state_default: 100 }, "t")).toBe(0);
        expect(neededFor({ state_default: 100 }, "t")).toBe(100);
        expect(neededFor({}, "t")).toBe(50);
    });
});
