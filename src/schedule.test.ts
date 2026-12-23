import { describe, expect, it } from "vitest";
import raw from "./data/schedule.json";
import { currentDay, matches, minutes, parseSchedule, type RawSchedule } from "./schedule";
import { picksMessage } from "./message";

const s = parseSchedule(raw as unknown as RawSchedule);

describe("schedule", () => {
    it("parses the bundled 40C3 snapshot", () => {
        expect(s.acronym).toBe("40c3");
        expect(s.days.map((d) => d.index)).toEqual([1, 2, 3, 4]);
        expect(s.talks.length).toBeGreaterThan(100);
        for (let i = 1; i < s.talks.length; i++) expect(s.talks[i].start).toBeGreaterThanOrEqual(s.talks[i - 1].start);
        const opening = s.talks.find((t) => /opening/i.test(t.title))!;
        expect(opening.end - opening.start).toBe(30 * 60_000);
    });
    it("durations", () => {
        expect(minutes("00:40")).toBe(40);
        expect(minutes("01:30")).toBe(90);
        expect(minutes("1:02:00")).toBe(1560);
    });
    it("current day clamps to the congress", () => {
        expect(currentDay(s, Date.parse("2026-12-01T12:00:00Z"))).toBe(1);
        expect(currentDay(s, Date.parse("2026-12-29T15:00:00+01:00"))).toBe(3);
        expect(currentDay(s, Date.parse("2027-01-10T12:00:00Z"))).toBe(4);
    });
    it("search covers speakers and rooms", () => {
        const t = s.talks.find((x) => x.speakers.length)!;
        expect(matches(t, t.speakers[0])).toBe(true);
        expect(matches(t, `${t.room} ${t.title.split(" ")[0]}`)).toBe(true);
        expect(matches(t, "zzzzqqq")).toBe(false);
    });
    it("posts picks grouped by day, escaped", () => {
        const picks = [s.talks[0], s.talks[s.talks.length - 1]];
        const m = picksMessage(s, picks, 0);
        expect(m.body).toContain("My 40C3 picks");
        expect(m.body).toContain("Day 1");
        expect(m.formatted_body).not.toMatch(/<script/);
        expect(m.formatted_body).toContain("<ul>");
        // "@room" or a member's name in a talk title must not ping anyone.
        expect(m["m.mentions"]).toEqual({});
    });
});

describe("untrusted schedule fields", () => {
    it("keeps only plain hex colours (they go into a style attribute)", async () => {
        const { hexColor } = await import("./schedule");
        expect(hexColor("#c892d6")).toBe("#c892d6");
        expect(hexColor("#888; position:fixed; inset:0")).toBe("#888888");
        expect(hexColor("red")).toBe("#888888");
        expect(hexColor(undefined)).toBe("#888888");
    });
    it("keeps only https links", async () => {
        const { httpsUrl } = await import("./schedule");
        expect(httpsUrl("https://events.ccc.de/congress/2026/hub/event/x")).toBe("https://events.ccc.de/congress/2026/hub/event/x");
        expect(httpsUrl("javascript:alert(1)")).toBeUndefined();
        expect(httpsUrl("http://example.org/")).toBeUndefined();
        expect(httpsUrl("not a url")).toBeUndefined();
    });
});

describe("search", () => {
    const talk = {
        title: "Wie und warum wir Matrix-Chats moderieren",
        subtitle: "",
        room: "distribute",
        track: "Ethics, Society and Politics",
        type: "Talk",
        code: "X",
        speakers: ["Har-Har Links", "Krzysztof Zając"],
    } as unknown as Parameters<typeof matches>[0];
    it("finds a speaker however they are written", () => {
        for (const q of ["harharlinks", "Har-Har Links", "har har", "HARHAR", "zajac", "Zając"]) expect(matches(talk, q)).toBe(true);
    });
    it("joins words across hyphens and still needs every word", () => {
        expect(matches(talk, "matrixchats moderieren")).toBe(true);
        expect(matches(talk, "harharlinks fediverse")).toBe(false);
        expect(matches(talk, "!!!")).toBe(false);
    });
});
