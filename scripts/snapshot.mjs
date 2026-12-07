// Refreshes src/data/schedule.json from the congress API: the schedule the
// bundle ships with, so the widget shows a Fahrplan offline and before the live
// fetch answers. Same shape as the API's schedule.json, only the fields the
// widget reads (speaker bios, avatars and attachments are dropped).
//
//   pnpm snapshot            (commit the result; the store build never fetches)
import { writeFile } from "node:fs/promises";

const URL_ = process.env.SCHEDULE_URL ?? "https://api.events.ccc.de/congress/2026/schedule.json";
const out = new URL("../src/data/schedule.json", import.meta.url);

const res = await fetch(URL_);
if (!res.ok) throw new Error(`${URL_}: HTTP ${res.status}`);
const { schedule } = await res.json();
const c = schedule.conference;

const KEEP = ["guid", "code", "date", "start", "duration", "end", "room", "title", "subtitle", "language", "track", "type", "abstract", "description", "url", "do_not_record"];
const talk = (e) => ({
    ...Object.fromEntries(KEEP.filter((k) => e[k] !== undefined && e[k] !== null && e[k] !== "").map((k) => [k, e[k]])),
    persons: (e.persons ?? []).map((p) => ({ public_name: p.public_name ?? p.name })),
});

const slim = {
    schedule: {
        version: schedule.version,
        conference: {
            acronym: c.acronym,
            title: c.title,
            start: c.start,
            end: c.end,
            time_zone_name: c.time_zone_name,
            url: c.url,
            tracks: c.tracks.map(({ name, color, slug }) => ({ name, color, slug })),
            rooms: c.rooms.map(({ name, slug, description_en }) => ({ name, slug, description_en })),
            days: c.days.map((d) => ({
                index: d.index,
                date: d.date,
                day_start: d.day_start,
                day_end: d.day_end,
                rooms: Object.fromEntries(Object.entries(d.rooms).map(([room, evs]) => [room, evs.map(talk)])),
            })),
        },
    },
};

await writeFile(out, JSON.stringify(slim) + "\n");
const n = slim.schedule.conference.days.reduce((s, d) => s + Object.values(d.rooms).flat().length, 0);
console.log(`${out.pathname}: ${n} events, version ${schedule.version}`);
