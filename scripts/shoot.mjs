// Screenshots of the demo (no client): pnpm build && node scripts/shoot.mjs
// Writes shots/<view>-<theme>-<width>.png. A fixed `now` during the congress.
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { chromium } from "@playwright/test";

const root = new URL("../", import.meta.url).pathname;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
    let p = new URL(req.url, "http://x").pathname;
    if (p.endsWith("/")) p += "index.html";
    try {
        res.writeHead(200, { "Content-Type": types[extname(p)] ?? "application/octet-stream" }).end(await readFile(join(root, "dist", p)));
    } catch {
        res.writeHead(404).end();
    }
}).listen(0);
const port = server.address().port;
const now = process.env.NOW ?? "2026-12-28T14:10:00+01:00";
await mkdir(join(root, "shots"), { recursive: true });
const browser = await chromium.launch();
const shots = (process.env.SHOTS ?? "now:light:420,day:dark:900,mine:light:420,room:dark:900,room-person:light:900").split(",");
try {
    for (const spec of shots) {
        const [view, theme, width] = spec.split(":");
        const page = await browser.newPage({ viewport: { width: Number(width), height: 820 }, colorScheme: theme });
        // Demo picks for "you" too, so My picks is not empty.
        await page.addInitScript(() => localStorage.setItem("de.minagawa.fahrplan.40c3.mine", JSON.stringify([])));
        await page.goto(`http://localhost:${port}/index.html#/?theme=${theme}&now=${encodeURIComponent(now)}&view=${view.split("-")[0]}`);
        await page.waitForSelector("li.talk, .center, .about");
        if (view === "mine" || view === "room" || view === "room-person") {
            // star a few talks of day 2
            await page.locator("nav .tab", { hasText: "Schedule" }).click();
            const stars = page.locator("li.talk .star");
            for (const i of [2, 5, 6, 11]) await stars.nth(i).click();
            await page.locator("nav .tab", { hasText: view.startsWith("room") ? "Room" : "My picks" }).click();
        }
        if (view === "room-person") await page.locator(".people .chip").nth(1).click();
        if (view === "day") await page.locator("li.talk .title").nth(1).click();
        const out = join(root, "shots", `${view}-${theme}-${width}.png`);
        await page.screenshot({ path: out });
        console.log(out);
        await page.close();
    }
} finally {
    await browser.close();
    server.close();
}
