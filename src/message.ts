/*
 * "Post my picks": one m.text message listing the starred talks by day, with a
 * link to each talk's page, so people without the widget see them too.
 */
import { formatter, type Schedule, type Talk } from "./schedule";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function picksMessage(s: Schedule, talks: Talk[], now: number) {
    const f = formatter(s.timeZone);
    // Only what is still to come, unless everything is over.
    const upcoming = talks.filter((t) => t.end > now);
    const list = upcoming.length ? upcoming : talks;
    const byDay = new Map<number, Talk[]>();
    for (const t of list) byDay.set(t.day, [...(byDay.get(t.day) ?? []), t]);

    const head = `⭐ My ${s.acronym.toUpperCase()} picks${upcoming.length && upcoming.length < talks.length ? " (still to come)" : ""}:`;
    const lines = [head];
    const html = [`<p><strong>${esc(head)}</strong></p>`];
    for (const [day, ts] of [...byDay].sort((a, b) => a[0] - b[0])) {
        lines.push("", `Day ${day}, ${f.day(ts[0].start)}`);
        html.push(`<p>Day ${day}, ${esc(f.day(ts[0].start))}</p><ul>`);
        for (const t of ts) {
            lines.push(`• ${f.time(t.start)} ${t.room}: ${t.title}${t.url ? ` <${t.url}>` : ""}`);
            const title = t.url ? `<a href="${esc(t.url)}">${esc(t.title)}</a>` : esc(t.title);
            html.push(`<li>${esc(f.time(t.start))} <em>${esc(t.room)}</em>: ${title}</li>`);
        }
        html.push("</ul>");
    }
    // Titles are partly written by participants ("…@HouseOfTea"): an explicit empty m.mentions
    // keeps "@room" or a member's name in a title from pinging anyone.
    return { msgtype: "m.text", body: lines.join("\n"), format: "org.matrix.custom.html", formatted_body: html.join(""), "m.mentions": {} };
}
