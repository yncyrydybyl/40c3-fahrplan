/*
 * The widget in an MSC4411/MSC4412 client: toger5's WidgetHostDriver + InMemoryBackend
 * (test/e2e/msc4412/host.ts), the widget loaded from its bare URL as an `m.widget` event.
 */
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const FAV = "de.minagawa.fahrplan.favourites";
const NS = "org.matrix.mscXXXX";
const ME = "@me:example.org";
const ADA = "@ada:example.org";
const BEN = "@ben:example.org";
const NOW = "2026-12-20T12:00:00+01:00";

const raw = JSON.parse(readFileSync(new URL("../../src/data/schedule.json", import.meta.url), "utf8"));
const talks = (raw.schedule.conference.days as { rooms: Record<string, { guid: string; title: string; date: string }[]> }[])
    .flatMap((d) => Object.values(d.rooms).flat())
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
const [T1, T2, T3] = talks;

let n = 0;
const ev = (type: string, content: Record<string, unknown>, sender = ADA, extra: Record<string, unknown> = {}) => ({
    type,
    content,
    sender,
    event_id: `$m${++n}`,
    origin_server_ts: 1_766_000_000_000 + n * 1000,
    ...extra,
});
const member = (u: string, name: string) => ev("m.room.member", { membership: "join", displayname: name }, u, { state_key: u });
const power = (events: Record<string, number> = {}, users: Record<string, number> = { [ADA]: 100 }) =>
    ev("m.room.power_levels", { users, users_default: 0, events, state_default: 50 }, ADA, { state_key: "" });
const favState = (u: string, ids: string[]) => ev(FAV, { conference: "40c3", talks: ids }, u, { state_key: u });
const favEvent = (u: string, ids: string[]) => ev(FAV, { conference: "40c3", talks: ids }, u);

type Host = {
    requested: string[][];
    state(): Record<string, unknown>[];
    timeline(): Record<string, unknown>[];
    pendingPagination(): unknown;
    resolvePagination(events: unknown[], startReached: boolean): void;
};

async function open(page: Page, fixture: Record<string, unknown>, params: Record<string, string> = {}): Promise<FrameLocator> {
    await page.route("https://api.events.ccc.de/**", (r) => r.abort());
    await page.setViewportSize({ width: 900, height: 800 });
    const widgetUrl = `http://localhost:4196/index.html#/?${new URLSearchParams({ now: NOW, ...params })}`;
    await page.addInitScript((f) => ((window as unknown as { __TEST_FIXTURE__: unknown }).__TEST_FIXTURE__ = f), { userId: ME, widgetUrl, ...fixture });
    await page.goto("http://localhost:4198/__msc4412__/index.html");
    return page.frameLocator("iframe");
}
const host = <T>(page: Page, fn: (h: Host) => T) => page.evaluate(`(${fn.toString()})(window.__host)`) as Promise<T>;

const baseRoom = (pl = power()) => [member(ADA, "Ada"), member(BEN, "Ben"), member(ME, "Me"), pl, favState(ADA, [T1.guid, T2.guid]), favEvent(BEN, [T2.guid])];

test("speaks MSC4412: new-style capabilities, context instead of URL templates", async ({ page }) => {
    const w = await open(page, { events: baseRoom() }, { view: "room" });
    await expect(w.locator("footer")).toContainText("widget API: MSC4412");
    const requested = await host(page, (h) => h.requested);
    const all = requested.flat();
    for (const c of [
        `widget:${NS}.send_event.state:${FAV}`,
        `widget:${NS}.send_event.timeline:${FAV}`,
        `widget:${NS}.read_timeline:${FAV}`,
        `widget:${NS}.paginate_timeline`,
        `host:${NS}.update_state:${FAV}`,
        `host:${NS}.update_state:m.room.member`,
        `host:${NS}.update_state:m.room.power_levels`,
        `widget:${NS}.get_matrix_context`,
    ])
        expect(all).toContain(c);
    expect(all.some((c) => c.startsWith("org.matrix.msc2762."))).toBe(false); // no legacy strings
    expect(all).not.toContain(`widget:${NS}.send_event.state:m.room.power_levels`); // only on Set up room
});

test("shows the room's picks: state pushed by update_state, history via read_timeline", async ({ page }) => {
    const w = await open(page, { events: baseRoom() }, { view: "room" });
    await expect(w.locator(".people .chip", { hasText: "Ada" })).toContainText("2");
    await expect(w.locator(".people .chip", { hasText: "Ben" })).toContainText("1");
    await expect(w.locator("li.talk").first()).toContainText(T2.title);
});

test("finds an old list by paginating the timeline", async ({ page }) => {
    // The cache holds only recent events; Ben's list is older, behind a pagination.
    const w = await open(page, { events: [member(ADA, "Ada"), member(BEN, "Ben"), member(ME, "Me"), power(), favState(ADA, [T1.guid])] }, { view: "room" });
    await expect(w.locator(".people .chip", { hasText: "Ada" })).toBeVisible();
    await expect.poll(() => host(page, (h) => !!h.pendingPagination())).toBe(true);
    const old = { ...favEvent(BEN, [T3.guid]), origin_server_ts: 1_700_000_000_000, room_id: "!room:example.org" };
    await page.evaluate((e) => (window as unknown as { __host: Host }).__host.resolvePagination([e], true), old);
    await expect(w.locator(".people .chip", { hasText: "Ben" })).toContainText("1");
    await w.locator(".people .chip", { hasText: "Ben" }).click();
    await expect(w.locator("li.talk")).toContainText(T3.title);
});

test("knows who I am from get_matrix_context and writes state under my id in a set-up room", async ({ page }) => {
    const w = await open(page, { events: baseRoom(power({ [FAV]: 0 })) }, { view: "day" });
    await w.getByRole("button", { name: `Add ${T3.title} to favourites` }).click();
    await expect
        .poll(() => host(page, (h) => h.state().filter((e) => e.type === "de.minagawa.fahrplan.favourites" && e.state_key === "@me:example.org").length))
        .toBe(1);
    const mine = await host(page, (h) => h.state().find((e) => e.state_key === "@me:example.org" && e.type === "de.minagawa.fahrplan.favourites"));
    expect((mine as { content: { talks: string[] } }).content.talks).toEqual([T3.guid]);
});

test("a member without the state permission shares through a timeline event", async ({ page }) => {
    const w = await open(page, { events: baseRoom() }, { view: "day" });
    await w.getByRole("button", { name: `Add ${T3.title} to favourites` }).click();
    await expect
        .poll(() => host(page, (h) => h.timeline().filter((e) => e.type === "de.minagawa.fahrplan.favourites" && e.sender === "@me:example.org").length))
        .toBe(1);
});

test("posts my picks as a message", async ({ page }) => {
    const w = await open(page, { events: baseRoom() }, { view: "day" });
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await w.locator("nav .tab", { hasText: "My picks" }).click();
    await w.getByRole("button", { name: "Post my picks to the chat" }).click();
    await expect.poll(() => host(page, (h) => h.timeline().filter((e) => e.type === "m.room.message").length)).toBe(1);
    const msg = await host(page, (h) => h.timeline().find((e) => e.type === "m.room.message"));
    expect(JSON.stringify(msg)).toContain(T1.title);
});

test("Set up room asks for the power-levels write separately and lowers one level", async ({ page }) => {
    const w = await open(page, { events: [member(ME, "Me"), power({ "m.room.name": 50 }, { [ME]: 100 })] }, { view: "room" });
    await expect(w.locator("footer")).toContainText("MSC4412");
    await w.getByRole("button", { name: "Set up room" }).click();
    await w.getByRole("button", { name: "Change this permission" }).click();
    await expect.poll(() => host(page, (h) => h.requested.length)).toBeGreaterThan(1);
    const last = await host(page, (h) => h.requested[h.requested.length - 1]);
    expect(last).toContain(`widget:${NS}.send_event.state:m.room.power_levels`);
    await expect
        .poll(() => host(page, (h) => JSON.stringify(h.state().find((e) => e.type === "m.room.power_levels")?.content)))
        .toContain(`"${FAV}":0`);
});

test("with every permission refused it is a personal Fahrplan", async ({ page }) => {
    const w = await open(page, { events: baseRoom(), denyAll: true }, { view: "day" });
    await expect(w.getByText("stay in this browser")).toBeVisible();
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await expect(w.getByRole("button", { name: `Remove ${T1.title} from favourites` })).toBeVisible();
});
