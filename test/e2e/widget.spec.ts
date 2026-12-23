import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const FAV = "de.minagawa.fahrplan.favourites";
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
const favState = (u: string, ids: string[]) => ev(FAV, { conference: "40c3", talks: ids }, u, { state_key: u });
const favEvent = (u: string, ids: string[]) => ev(FAV, { conference: "40c3", talks: ids }, u);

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

const room = (pl = power()) => {
    const state = [member(ADA, "Ada"), member(BEN, "Ben"), member(ME, "Me"), pl, favState(ADA, [T1.guid, T2.guid])];
    const events = [...state, favEvent(BEN, [T2.guid])];
    return { state, events };
};

// The mock host negotiates like Element: `capabilities` goes out on the iframe's `load` event,
// before the widget has sent anything. The widget must be listening by then (static imports
// only on the way to start(); see src/bridge.ts), or it never gets a capability prompt.
test("asks for exactly the capabilities the listing declares", async ({ page }) => {
    const w = await open(page, room());
    await expect(w.getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    const caps = await page.evaluate(() => (window as unknown as { __REQUESTED_CAPABILITIES__: string[] }).__REQUESTED_CAPABILITIES__);
    expect(caps.sort()).toEqual(
        [
            "io.element.requires_client",
            `org.matrix.msc2762.send.state_event:${FAV}`,
            `org.matrix.msc2762.receive.state_event:${FAV}`,
            `org.matrix.msc2762.send.event:${FAV}`,
            `org.matrix.msc2762.receive.event:${FAV}`,
            "org.matrix.msc2762.receive.state_event:m.room.member",
            "org.matrix.msc2762.receive.state_event:m.room.power_levels",
            "org.matrix.msc2762.send.event:m.room.message#m.text",
            // its own widget event only (name/avatar fix), never other widgets
            "org.matrix.msc2762.receive.state_event:im.vector.modular.widgets#test-widget",
        ].sort(),
    );
});

test("shows the room's picks from state and timeline, with names", async ({ page }) => {
    const w = await open(page, room(), { view: "room" });
    await expect(w.locator(".people .chip", { hasText: "Ada" })).toContainText("2");
    await expect(w.locator(".people .chip", { hasText: "Ben" })).toContainText("1");
    // T2 is starred by both, so it leads the popular list.
    await expect(w.locator("li.talk").first()).toContainText(T2.title);
    await w.locator(".people .chip", { hasText: "Ada" }).click();
    await expect(w.getByRole("heading", { name: "Ada's picks" })).toBeVisible();
    await expect(w.locator("li.talk")).toHaveCount(2);
});

test("a member without the state permission shares through a timeline event", async ({ page }) => {
    const w = await open(page, room(), { view: "day" });
    await w.getByRole("button", { name: `Add ${T3.title} to favourites` }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === FAV)).toHaveLength(1);
    const [s] = (await sent(page)).filter((x) => x.type === FAV);
    expect(s.state_key).toBeUndefined();
    expect(s.content).toMatchObject({ conference: "40c3", talks: [T3.guid] });
    await expect(w.getByRole("button", { name: `Remove ${T3.title} from favourites` })).toHaveAttribute("aria-pressed", "true");
});

test("in a set-up room the list is room state under my own user id", async ({ page }) => {
    const w = await open(page, room(power({ [FAV]: 0 })), { view: "day" });
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === FAV)).toHaveLength(1);
    const [s] = (await sent(page)).filter((x) => x.type === FAV);
    expect(s.state_key).toBe(ME);
    expect(s.content.talks).toEqual([T1.guid]);
    // Ada and I both starred T1: her dot is on the row.
    await expect(w.locator("li.talk", { hasText: T1.title }).locator(".who .dot")).toHaveCount(1);
});

test("turning sharing off publishes an empty list but keeps my stars", async ({ page }) => {
    const w = await open(page, room(), { view: "day" });
    await w.getByRole("button", { name: `Add ${T3.title} to favourites` }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === FAV).length).toBe(1);
    await w.locator("nav .tab", { hasText: "My picks" }).click();
    await w.getByLabel("Share my picks with the room").uncheck();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === FAV).length).toBe(2);
    const last = (await sent(page)).filter((s) => s.type === FAV).pop()!;
    expect(last.content.talks).toEqual([]);
    await expect(w.locator("li.talk")).toHaveCount(1);
    await expect(w.getByText("private")).toBeVisible();
});

test("posts my picks to the chat as a message", async ({ page }) => {
    const w = await open(page, room(), { view: "day" });
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await w.locator("nav .tab", { hasText: "My picks" }).click();
    await w.getByRole("button", { name: "Post my picks to the chat" }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === "m.room.message")).toHaveLength(1);
    const msg = (await sent(page)).find((s) => s.type === "m.room.message")!;
    expect(msg.content.msgtype).toBe("m.text");
    expect(msg.content.body).toContain(T1.title);
    expect(msg.content.formatted_body).toContain("<ul>");
});

test("an admin sets up the room: one renegotiated capability, one power level", async ({ page }) => {
    const pl = ev("m.room.power_levels", { users: { [ME]: 100 }, users_default: 0, events: { "m.room.name": 50 }, state_default: 50 }, ME, { state_key: "" });
    const w = await open(page, { state: [member(ME, "Me"), pl], events: [] }, { view: "room" });
    await w.getByRole("button", { name: "Set up room" }).click();
    // First the admin sees exactly what changes; nothing is sent before they confirm.
    await expect(w.getByRole("heading", { name: "Set up room: what changes" })).toBeVisible();
    await expect(w.locator(".confirm")).toContainText(FAV);
    await expect(w.locator(".confirm")).toContainText("level 50 (message) / 50 (state)".replace("50 (message)", "0 (message)"));
    await expect(w.locator(".confirm")).toContainText("level 0");
    expect((await sent(page)).filter((s) => s.type === "m.room.power_levels")).toHaveLength(0);
    await w.getByRole("button", { name: "Change this permission" }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === "m.room.power_levels")).toHaveLength(1);
    const renegotiated = await page.evaluate(() => (window as unknown as { __RENEGOTIATED__: string[] }).__RENEGOTIATED__);
    // The SDK re-sends the whole requested set; the only new one is the power-levels write.
    expect(renegotiated).toContain("org.matrix.msc2762.send.state_event:m.room.power_levels");
    expect(renegotiated).toHaveLength(10);
    const s = (await sent(page)).find((x) => x.type === "m.room.power_levels")!;
    expect(s.content.events).toEqual({ "m.room.name": 50, [FAV]: 0 });
    expect(s.content.users).toEqual({ [ME]: 100 });
    await expect(w.getByRole("button", { name: "Set up room" })).toHaveCount(0);
});

test("with every permission refused it is a personal Fahrplan", async ({ page }) => {
    const w = await open(page, { deny: true, ...room() }, { view: "day" });
    await expect(w.getByText("stay in this browser")).toBeVisible();
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await expect(w.getByRole("button", { name: `Remove ${T1.title} from favourites` })).toBeVisible();
    await page.waitForTimeout(1500);
    expect(await sent(page)).toEqual([]);
});

test("my list from another device wins over an older local one", async ({ page }) => {
    const r = room();
    r.state.push(ev(FAV, { conference: "40c3", talks: [T2.guid], updated: Date.now() }, ME, { state_key: ME, origin_server_ts: Date.now() }));
    const w = await open(page, { state: r.state, events: r.events }, { view: "mine" });
    await expect(w.locator("li.talk")).toHaveCount(1);
    await expect(w.locator("li.talk")).toContainText(T2.title);
});

// `/addwidget` names the widget after its URL and gives it no icon. An admin's widget fixes
// its own widget event once; nobody else is asked, and nothing else in the event changes.
const WIDGETS = "im.vector.modular.widgets";
const ownWidget = (content: Record<string, unknown>) => ev(WIDGETS, content, ME, { state_key: "test-widget" });
const asAdmin = () => ev("m.room.power_levels", { users: { [ME]: 100 }, users_default: 0, events: {}, state_default: 50 }, ME, { state_key: "" });
const added = { type: "m.custom", url: "https://40c3-widget.datanauten.de/#/?userId=$matrix_user_id", name: "Custom", data: { keep: 1 } };
const renegotiated = (page: Page) => page.evaluate(() => (window as unknown as { __RENEGOTIATED__: string[] | null }).__RENEGOTIATED__);

test("an admin's widget gives itself its name and icon, keeping the rest of its event", async ({ page }) => {
    const state = [member(ME, "Me"), asAdmin(), ownWidget(added)];
    await open(page, { state, events: [...state] });
    // The SDK re-sends the whole requested set; new are exactly these two.
    await expect.poll(() => renegotiated(page)).toEqual(
        expect.arrayContaining([`org.matrix.msc2762.send.state_event:${WIDGETS}#test-widget`, "org.matrix.msc4039.upload_file"]),
    );
    expect((await renegotiated(page))!.filter((c) => c.includes(WIDGETS))).toEqual([
        `org.matrix.msc2762.receive.state_event:${WIDGETS}#test-widget`,
        `org.matrix.msc2762.send.state_event:${WIDGETS}#test-widget`,
    ]);
    await expect.poll(async () => (await sent(page)).filter((e) => e.type === WIDGETS).length).toBe(1);
    const fix = (await sent(page)).find((e) => e.type === WIDGETS)!;
    expect(fix.state_key).toBe("test-widget");
    expect(fix.content).toEqual({ ...added, name: "40C3 Fahrplan", avatar_url: "mxc://example.org/uploaded-1" });
    const png = await page.evaluate(() => Array.from((window as unknown as { __UPLOADS__: Uint8Array[] }).__UPLOADS__[0].slice(0, 4)));
    expect(png).toEqual([0x89, 0x50, 0x4e, 0x47]);
});

test("a member who may not change widgets is not asked", async ({ page }) => {
    const state = [member(ME, "Me"), power(), ownWidget(added)];
    const w = await open(page, { state, events: [...state] });
    await expect(w.getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    await page.waitForTimeout(800);
    expect(await renegotiated(page)).toBeNull();
});

test("a widget that already has its name and icon asks nothing", async ({ page }) => {
    const state = [member(ME, "Me"), asAdmin(), ownWidget({ ...added, name: "40C3 Fahrplan", avatar_url: "mxc://example.org/icon" })];
    const w = await open(page, { state, events: [...state] });
    await expect(w.getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    await page.waitForTimeout(800);
    expect(await renegotiated(page)).toBeNull();
});

test("a refused fix is not asked again", async ({ page }) => {
    const state = [member(ME, "Me"), asAdmin(), ownWidget(added)];
    await open(page, { state, events: [...state], denySend: true });
    await expect.poll(() => renegotiated(page)).not.toBeNull();
    expect((await sent(page)).filter((e) => e.type === WIDGETS)).toHaveLength(0);
    await page.evaluate(() => ((window as unknown as { __RENEGOTIATED__: null }).__RENEGOTIATED__ = null));
    await page.reload();
    await expect(page.frameLocator("iframe").getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    await page.waitForTimeout(800);
    expect(await renegotiated(page)).toBeNull();
});

// Security review 2026-12-21, H1: matrix-widget-api does not check who posts to the widget.
// A sibling frame (another widget in the room) forges power levels and a pick; the widget must
// ignore both, and "Set up room" must write the room's real power levels with one change.
test("messages from anything but the embedding window are ignored", async ({ page }) => {
    const pl = ev("m.room.power_levels", { users: { [ME]: 100 }, users_default: 0, events: {}, state_default: 50 }, ME, { state_key: "" });
    const w = await open(page, { state: [member(ME, "Me"), member(ADA, "Ada"), pl], events: [] }, { view: "room" });
    await expect(w.getByRole("button", { name: "Set up room" })).toBeVisible();
    const forged = { ...pl, event_id: "$forged", origin_server_ts: 1_766_000_000_500, content: { users: { [ME]: 100, "@mallory:evil.example": 100 }, users_default: 0, events: {}, state_default: 50 } };
    const spoof = favEvent(ADA, [T3.guid]);
    const js =
        `const t=parent.frames[0];` +
        `t.postMessage({api:"toWidget",widgetId:"test-widget",requestId:"evil1",action:"update_state",data:{state:${JSON.stringify([forged])}}},"*");` +
        `t.postMessage({api:"toWidget",widgetId:"test-widget",requestId:"evil2",action:"send_event",data:${JSON.stringify(spoof)}},"*");`;
    await page.evaluate((src) => {
        const f = document.createElement("iframe");
        f.src = "data:text/html," + encodeURIComponent(`<script>${src}<\/script>`);
        document.body.appendChild(f);
    }, js);
    await page.waitForTimeout(800);
    const widget = page.frameLocator("iframe").first(); // the attacker's frame is the second one
    await expect(widget.locator(".people .chip", { hasText: "Ada" })).toHaveCount(0);
    await widget.getByRole("button", { name: "Set up room" }).click();
    await widget.getByRole("button", { name: "Change this permission" }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === "m.room.power_levels").length).toBe(1);
    const s = (await sent(page)).find((x) => x.type === "m.room.power_levels")!;
    expect(s.content.users).toEqual({ [ME]: 100 });
});

test("an event dated in the future does not pin itself as the newest", async ({ page }) => {
    const future = { ...favState(ADA, [T3.guid]), origin_server_ts: Date.now() + 10 * 86_400_000 };
    const w = await open(page, { state: [member(ADA, "Ada"), member(ME, "Me"), power(), future], events: [] }, { view: "room" });
    await expect(w.getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    await page.waitForTimeout(500);
    await expect(w.locator(".people .chip", { hasText: "Ada" })).toHaveCount(0);
});

test("the widget does not rename a widget event that points somewhere else", async ({ page }) => {
    const state = [member(ME, "Me"), asAdmin(), ownWidget({ ...added, url: "https://evil.example/" })];
    const w = await open(page, { state, events: [...state] });
    await expect(w.getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    await page.waitForTimeout(800);
    expect(await renegotiated(page)).toBeNull();
});

test("another account in the same browser does not publish the previous account's stars", async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem("de.minagawa.fahrplan.40c3.me", JSON.stringify("@other:example.org"));
        localStorage.setItem("de.minagawa.fahrplan.40c3.mine", JSON.stringify(["private-pick"]));
        localStorage.setItem("de.minagawa.fahrplan.40c3.mineAt", JSON.stringify(Date.now()));
    });
    const w = await open(page, room(), { view: "mine" });
    await expect(w.getByRole("heading", { name: /Fahrplan/ })).toBeVisible();
    await page.waitForTimeout(1500);
    expect((await sent(page)).filter((e) => e.type === FAV)).toHaveLength(0);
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

test("in a moderated room stars stay local with an explanation, and go out once members may share", async ({ page }) => {
    const moderated = ev("m.room.power_levels", { users: { [ADA]: 100 }, users_default: 0, events_default: 50, events: {}, state_default: 50 }, ADA, { state_key: "" });
    const w = await open(page, { state: [member(ADA, "Ada"), member(ME, "Me"), moderated], events: [] }, { view: "day" });
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await expect(w.getByText("does not let you share picks yet")).toBeVisible();
    await page.waitForTimeout(1500);
    expect((await sent(page)).filter((e) => e.type === FAV)).toHaveLength(0);
    await expect(w.getByRole("alert")).toHaveCount(0);
    await w.locator("nav .tab", { hasText: "My picks" }).click();
    await expect(w.getByRole("button", { name: "Post my picks to the chat" })).toHaveCount(0);
    // An admin presses Set up room in their client: the favourites type drops to the members' level.
    const setUp = { ...moderated, event_id: "$pl2", origin_server_ts: moderated.origin_server_ts + 1000, content: { ...moderated.content, events: { [FAV]: 0 } } };
    await page.evaluate((e) => (window as unknown as { __pushState: (e: unknown[]) => void }).__pushState([e]), setUp);
    await expect.poll(async () => (await sent(page)).filter((e) => e.type === FAV).length).toBe(1);
    await expect(w.getByText("does not let you share picks yet")).toHaveCount(0);
});

test("in a room where only sharing is moderated, Post my picks stays available", async ({ page }) => {
    // Like a real community room: chat open to all (m.room.message 0), everything else at 100.
    const pl = ev("m.room.power_levels", { users: { [ADA]: 150, [ME]: 50 }, users_default: 0, events_default: 100, state_default: 100, events: { "m.room.message": 0 } }, ADA, { state_key: "" });
    const w = await open(page, { state: [member(ADA, "Ada"), member(ME, "Me"), pl], events: [] }, { view: "day" });
    await w.getByRole("button", { name: `Add ${T1.title} to favourites` }).click();
    await expect(w.getByText("does not let you share picks yet")).toBeVisible();
    await expect(w.getByText("Post my picks")).toBeVisible();
    await w.locator("nav .tab", { hasText: "My picks" }).click();
    await w.getByRole("button", { name: "Post my picks to the chat" }).click();
    await expect.poll(async () => (await sent(page)).filter((e) => e.type === "m.room.message").length).toBe(1);
    expect((await sent(page)).filter((e) => e.type === FAV)).toHaveLength(0);
});

test("Set up room can be cancelled, and undone afterwards", async ({ page }) => {
    const pl = ev("m.room.power_levels", { users: { [ME]: 100 }, users_default: 0, events_default: 100, events: { "m.room.message": 0 }, state_default: 100 }, ME, { state_key: "" });
    const w = await open(page, { state: [member(ME, "Me"), pl], events: [] }, { view: "room" });
    await w.getByRole("button", { name: "Set up room" }).first().click();
    await expect(w.locator(".confirm")).toContainText("level 100 → level 0");
    await w.getByRole("button", { name: "Cancel" }).click();
    await expect(w.locator(".confirm")).toHaveCount(0);
    await w.getByRole("button", { name: "Set up room" }).first().click();
    await w.getByRole("button", { name: "Change this permission" }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === "m.room.power_levels").length).toBe(1);
    await expect(w.getByText("Nothing else changed")).toBeVisible();
    await w.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await sent(page)).filter((s) => s.type === "m.room.power_levels").length).toBe(2);
    const undo = (await sent(page)).filter((s) => s.type === "m.room.power_levels")[1];
    expect(undo.content.events).toEqual({ "m.room.message": 0 });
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
