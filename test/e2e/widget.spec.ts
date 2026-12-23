import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const SEL = "de.bitbetter.conference_schedule.selection";
const CONFIG = "de.bitbetter.conference_schedule.config";
const ME = "@me:example.org";
const ADA = "@ada:example.org";
const BEN = "@ben:example.org";

// Real talk ids from the bundled snapshot (the live fetch is blocked in tests).
const raw = JSON.parse(readFileSync(new URL("../../src/data/schedule.json", import.meta.url), "utf8"));
const talks = raw.schedule.conference.days.flatMap((d: { rooms: Record<string, { guid: string; title: string; date: string }[]> }) => Object.values(d.rooms).flat()) as {
    guid: string;
    title: string;
    date: string;
}[];
talks.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
const [T1, T2, T3] = talks;
const NOW = "2026-12-20T12:00:00+01:00"; // before the congress: everything is upcoming

let n = 0;
const ev = (type: string, content: Record<string, unknown>, sender = ADA, extra: Record<string, unknown> = {}) => ({
    type,
    content,
    sender,
    event_id: `$f${++n}`,
    origin_server_ts: 1_766_000_000_000 + n,
    room_id: "!room:example.org",
    ...extra,
});
const member = (u: string, name: string) => ev("m.room.member", { membership: "join", displayname: name }, u, { state_key: u });
const power = (events: Record<string, number> = {}) =>
    ev("m.room.power_levels", { users: { [ADA]: 100 }, users_default: 0, events, state_default: 50 }, ADA, { state_key: "" });
const pick = (u: string, ids: string[]) => ev(SEL, { favorites: ids }, u, { state_key: u });
const mine = (page: Page) => sent(page).then((all) => all.filter((s) => s.type === SEL));

type Sent = { type: string; state_key?: string; content: Record<string, unknown> };
const sent = (page: Page) => page.evaluate(() => (window as unknown as { __SENT__: Sent[] }).__SENT__);

async function open(page: Page, fixture: Record<string, unknown>, params: Record<string, string> = {}) {
    await page.route("https://api.events.ccc.de/**", (r) => r.abort());
    await page.setViewportSize({ width: 900, height: 800 });
    await page.addInitScript((f) => ((window as unknown as { __TEST_FIXTURE__: unknown }).__TEST_FIXTURE__ = f), {
        userId: ME,
        params: { userId: ME, now: NOW, ...params },
        ...fixture,
    });
    await page.goto("/__test__/index.html");
    return page.frameLocator("iframe");
}

/** A room: state is pushed on approval and answers read_events (state_key: true), like Element. */
const room = (pl = power(), extra: ReturnType<typeof ev>[] = []) => {
    const state = [member(ADA, "Ada"), member(BEN, "Ben"), member(ME, "Me"), pl, pick(ADA, [T1.guid, T2.guid]), pick(BEN, [T2.guid]), ...extra];
    return { state, events: [...state] };
};
const shared = () => power({ [SEL]: 0 });
const asAdmin = (extra: Record<string, unknown> = {}) =>
    ev("m.room.power_levels", { users: { [ME]: 100 }, users_default: 0, events: {}, state_default: 50, ...extra }, ME, { state_key: "" });

test("asks for its own list, the room's lists and the chat, nothing more", async ({ page }) => {
    const w = await open(page, room());
    await expect(w.getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    const caps = await page.evaluate(() => (window as unknown as { __REQUESTED_CAPABILITIES__: string[] }).__REQUESTED_CAPABILITIES__);
    expect(caps.sort()).toEqual(
        [
            "io.element.requires_client",
            `org.matrix.msc2762.send.state_event:${SEL}#${ME}`,
            `org.matrix.msc2762.receive.state_event:${SEL}`,
            `org.matrix.msc2762.receive.state_event:${CONFIG}`,
            "org.matrix.msc2762.receive.state_event:m.room.member",
            "org.matrix.msc2762.receive.state_event:m.room.power_levels",
            "org.matrix.msc2762.receive.state_event:m.room.create",
            "org.matrix.msc2762.send.event:m.room.message#m.text",
        ].sort(),
    );
});

test("shows everyone's picks from room state, with names", async ({ page }) => {
    const w = await open(page, room(), { view: "room" });
    await expect(w.locator(".people .chip", { hasText: "Ada" })).toContainText("2");
    await expect(w.locator(".people .chip", { hasText: "Ben" })).toContainText("1");
    await expect(w.locator("li.talk").first()).toContainText(T2.title); // starred by both
    await w.locator(".people .chip", { hasText: "Ada" }).click();
    await expect(w.getByRole("heading", { name: "Ada's picks" })).toBeVisible();
    await expect(w.locator("li.talk")).toHaveCount(2);
});

test("a list stored under someone else's user id is ignored", async ({ page }) => {
    const forged = ev(SEL, { favorites: [T3.guid] }, BEN, { state_key: ADA });
    const w = await open(page, { state: [member(ADA, "Ada"), member(ME, "Me"), power(), forged], events: [forged] }, { view: "room" });
    await expect(w.getByText("Nobody else in this room has shared picks yet")).toBeVisible();
});

test("in a set-up room a star is my selection, under my own user id", async ({ page }) => {
    const w = await open(page, room(shared()), { view: "day" });
    await w.getByRole("button", { name: `Add ${T3.title} to favourites` }).click();
    await expect.poll(async () => (await mine(page)).length).toBe(1);
    const [s] = await mine(page);
    expect(s.state_key).toBe(ME);
    expect(s.content).toEqual({ favorites: [T3.guid] });
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await expect(w.locator("li.talk", { hasText: T1.title }).locator(".who .dot")).toHaveCount(1); // Ada's
});

test("turning sharing off publishes an empty list but keeps my stars", async ({ page }) => {
    const w = await open(page, room(shared()), { view: "day" });
    await w.getByRole("button", { name: `Add ${T3.title} to favourites` }).click();
    await expect.poll(async () => (await mine(page)).length).toBe(1);
    await w.locator("nav .tab", { hasText: "My picks" }).click();
    await w.getByLabel("Share my picks with the room").uncheck();
    await expect.poll(async () => (await mine(page)).length).toBe(2);
    expect((await mine(page)).pop()!.content).toEqual({ favorites: [] });
    await expect(w.locator("li.talk")).toHaveCount(1);
    await expect(w.getByText("private")).toBeVisible();
});

test("my list from another device or app wins over an older local one", async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem("de.minagawa.fahrplan.40c3.me", JSON.stringify("@me:example.org"));
        localStorage.setItem("de.minagawa.fahrplan.40c3.mine", JSON.stringify(["old"]));
        localStorage.setItem("de.minagawa.fahrplan.40c3.mineAt", JSON.stringify(1));
    });
    const w = await open(page, room(shared(), [pick(ME, [T1.guid])]), { view: "mine" });
    await expect(w.locator("li.talk")).toHaveCount(1);
    await expect(w.locator("li.talk")).toContainText(T1.title);
    await page.waitForTimeout(1500);
    expect(await mine(page)).toHaveLength(0); // nothing to correct
});

test("a change from another device arriving live is taken over", async ({ page }) => {
    const w = await open(page, room(shared()), { view: "mine" });
    await expect(w.getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    await page.evaluate((e) => (window as unknown as { __pushState: (x: unknown[]) => void }).__pushState([e]), { ...pick(ME, [T2.guid]), origin_server_ts: Date.now() + 1000 });
    await expect(w.locator("li.talk")).toContainText(T2.title);
});

test("posts my picks to the chat as a message", async ({ page }) => {
    const w = await open(page, room(), { view: "day" });
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await w.locator("nav .tab", { hasText: "My picks" }).click();
    await w.getByRole("button", { name: "Post my picks to the chat" }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === "m.room.message")).toHaveLength(1);
    const msg = (await sent(page)).find((s) => s.type === "m.room.message")!;
    expect(msg.content.body).toContain(T1.title);
    expect(msg.content["m.mentions"]).toEqual({});
});

test("in a room that is not set up, stars stay local and go out once an admin sets it up", async ({ page }) => {
    const w = await open(page, room(), { view: "day" });
    await expect(w.getByText("This room is not set up for sharing picks yet")).toBeVisible();
    await expect(w.getByText("Post my picks")).toBeVisible();
    await w.getByRole("button", { name: `Add ${T3.title} to favourites` }).click();
    await page.waitForTimeout(1500);
    expect(await mine(page)).toHaveLength(0);
    await expect(w.locator(".banner.err")).toHaveCount(0);
    // Someone sets the room up elsewhere: the waiting list goes out.
    await page.evaluate((e) => (window as unknown as { __pushState: (x: unknown[]) => void }).__pushState([e]), { ...shared(), origin_server_ts: Date.now() });
    await expect.poll(async () => (await mine(page)).length).toBe(1);
    expect((await mine(page))[0].content).toEqual({ favorites: [T3.guid] });
});

test("Set up room explains first, then changes one power level and marks the room", async ({ page }) => {
    const pl = asAdmin({ events: { "m.room.name": 50 } });
    const w = await open(page, { state: [member(ME, "Me"), pl], events: [pl] }, { view: "room" });
    await w.getByRole("button", { name: "Set up room" }).first().click();
    await expect(w.getByRole("heading", { name: "Set up room: what changes" })).toBeVisible();
    await expect(w.locator(".confirm")).toContainText("level 50 → level 0");
    expect(await sent(page)).toHaveLength(0);
    await w.getByRole("button", { name: "Change this permission" }).click();
    await expect.poll(async () => (await sent(page)).length).toBe(2);
    const renegotiated = await page.evaluate(() => (window as unknown as { __RENEGOTIATED__: string[] }).__RENEGOTIATED__);
    expect(renegotiated).toEqual(expect.arrayContaining(["org.matrix.msc2762.send.state_event:m.room.power_levels", `org.matrix.msc2762.send.state_event:${CONFIG}`]));
    const [power_, config] = await sent(page);
    expect(power_.content).toEqual({ ...pl.content, events: { "m.room.name": 50, [SEL]: 0 } });
    expect(config).toMatchObject({ type: CONFIG, state_key: "", content: { schedule_url: "https://api.events.ccc.de/congress/2026/schedule.json" } });
    await expect(w.getByText("Nothing else changed")).toBeVisible();
});

test("Set up room can be cancelled, and undone afterwards", async ({ page }) => {
    const pl = asAdmin({ events_default: 100, events: { "m.room.message": 0 }, state_default: 100 });
    const w = await open(page, { state: [member(ME, "Me"), pl], events: [pl] }, { view: "room" });
    await w.getByRole("button", { name: "Set up room" }).first().click();
    await expect(w.locator(".confirm")).toContainText("level 100 → level 0");
    await w.getByRole("button", { name: "Cancel" }).click();
    await expect(w.locator(".confirm")).toHaveCount(0);
    await w.getByRole("button", { name: "Set up room" }).first().click();
    await w.getByRole("button", { name: "Change this permission" }).click();
    await expect(w.getByText("Nothing else changed")).toBeVisible();
    await w.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === "m.room.power_levels").length).toBe(2);
    expect((await sent(page)).filter((s) => s.type === "m.room.power_levels")[1].content.events).toEqual({ "m.room.message": 0 });
});

test("the creator of a v12 room may set it up although the power levels do not list them", async ({ page }) => {
    const create = ev("m.room.create", { room_version: "12" }, ME, { state_key: "" });
    const pl = ev("m.room.power_levels", { users: {}, users_default: 0, events: {}, state_default: 50 }, ME, { state_key: "" });
    const w = await open(page, { state: [member(ME, "Me"), create, pl], events: [create, pl] }, { view: "room" });
    await expect(w.getByRole("button", { name: "Set up room" }).first()).toBeVisible();
});

test("a member who may not set up the room is told to ask an admin", async ({ page }) => {
    const w = await open(page, room(), { view: "room" });
    await expect(w.getByText("A room admin can press “Set up room” here")).toBeVisible();
    await expect(w.getByRole("button", { name: "Set up room" })).toHaveCount(0);
});

test("with every permission refused it is a personal Fahrplan", async ({ page }) => {
    const w = await open(page, { ...room(), deny: true }, { view: "day" });
    await expect(w.getByText("The room is not shared with this widget")).toBeVisible();
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await page.waitForTimeout(1500);
    expect(await sent(page)).toHaveLength(0);
});

test("messages from anything but the embedding window are ignored", async ({ page }) => {
    const pl = asAdmin();
    const w = await open(page, { state: [member(ME, "Me"), member(ADA, "Ada"), pl], events: [pl] }, { view: "room" });
    await expect(w.getByRole("button", { name: "Set up room" }).first()).toBeVisible();
    const forgedPl = { ...pl, event_id: "$forged", origin_server_ts: Date.now(), content: { users: { [ME]: 100, "@mallory:evil.example": 100 }, users_default: 0, events: {}, state_default: 50 } };
    const spoof = pick(ADA, [T3.guid]);
    const js =
        `const t=parent.frames[0];` +
        `t.postMessage({api:"toWidget",widgetId:"test-widget",requestId:"evil1",action:"update_state",data:{state:${JSON.stringify([forgedPl, spoof])}}},"*");`;
    await page.evaluate((src) => {
        const f = document.createElement("iframe");
        f.src = "data:text/html," + encodeURIComponent(`<script>${src}<\/script>`);
        document.body.appendChild(f);
    }, js);
    await page.waitForTimeout(800);
    const widget = page.frameLocator("iframe").first();
    await expect(widget.locator(".people .chip", { hasText: "Ada" })).toHaveCount(0);
    await widget.getByRole("button", { name: "Set up room" }).first().click();
    await widget.getByRole("button", { name: "Change this permission" }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === "m.room.power_levels").length).toBe(1);
    expect((await sent(page)).find((x) => x.type === "m.room.power_levels")!.content.users).toEqual({ [ME]: 100 });
});

test("another account in the same browser does not publish the previous account's stars", async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem("de.minagawa.fahrplan.40c3.me", JSON.stringify("@other:example.org"));
        localStorage.setItem("de.minagawa.fahrplan.40c3.mine", JSON.stringify(["private-pick"]));
        localStorage.setItem("de.minagawa.fahrplan.40c3.mineAt", JSON.stringify(Date.now()));
    });
    const w = await open(page, room(shared()), { view: "mine" });
    await expect(w.getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    await page.waitForTimeout(1500);
    expect(await mine(page)).toHaveLength(0);
    const kept = await page.frames()[1].evaluate(() => localStorage.getItem("de.minagawa.fahrplan.40c3.mine@@other:example.org"));
    expect(JSON.parse(kept!)).toEqual(["private-pick"]);
});

test("About explains the widget and links to its source", async ({ page }) => {
    const w = await open(page, room());
    await w.getByRole("button", { name: "About" }).click();
    await expect(w.getByRole("heading", { name: "About" })).toBeVisible();
    await expect(w.getByRole("link", { name: "source and documentation" })).toHaveAttribute("href", "https://github.com/yncyrydybyl/40c3-fahrplan");
    await w.getByRole("button", { name: "Back to the Fahrplan" }).click();
    await expect(w.getByRole("heading", { name: "About" })).toHaveCount(0);
});

test("Reload fetches the Fahrplan again and shows when", async ({ page }) => {
    let calls = 0;
    await page.route("https://api.events.ccc.de/**", (r) => {
        calls++;
        return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(raw) });
    });
    await page.setViewportSize({ width: 900, height: 800 });
    await page.addInitScript((f) => ((window as unknown as { __TEST_FIXTURE__: unknown }).__TEST_FIXTURE__ = f), { userId: ME, params: { userId: ME, now: NOW } });
    await page.goto("/__test__/index.html");
    const w = page.frameLocator("iframe");
    await expect(w.locator("footer")).toContainText("Live Fahrplan, updated");
    const before = calls;
    await w.getByRole("button", { name: "Reload" }).click();
    await expect.poll(() => calls).toBe(before + 1);
    await expect(w.getByRole("button", { name: "Reload" })).toBeEnabled();
});
