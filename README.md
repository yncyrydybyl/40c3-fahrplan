# 40C3 Fahrplan — a Matrix widget

The schedule of the 40th Chaos Communication Congress (27–30 December 2026) as an
app inside a Matrix room. Star the talks you want to see, see what everyone else in the room
starred, and post your list to the chat. Unofficial; data from
[fahrplan.events.ccc.de](https://fahrplan.events.ccc.de/congress/2026/fahrplan/).

![The schedule view: one day, grouped by start time, a talk opened with its abstract, the avatars of people in the room who starred a talk](docs/schedule.png)

<p>
  <img src="docs/now-phone.png" width="300" alt="The Now view on a phone: per stage the running talk with a progress bar and the next one">
  <img src="docs/room-dark.png" width="520" alt="The Room view in dark mode: the talks starred in the room, most popular first, with who starred them">
</p>

The screenshots show the widget's demo mode (four made-up people), which is what you get when you
open the page outside a Matrix client.

## Use it

In a room in Element Web or Desktop, type:

```
/addwidget https://40c3-widget.datanauten.de/#/?userId=$matrix_user_id&theme=$org.matrix.msc2873.client_theme
```

or open it from the [Marcade store](https://marcade.store/de.minagawa.40c3-fahrplan/). Element asks
which permissions the widget may have; refuse them all and it is still a personal Fahrplan whose
stars stay in your browser. To just look at it: <https://40c3-widget.datanauten.de/> (demo mode).

## Features

- **Now**: per stage, the talk running now with a progress bar, and the next one; your next
  picks on top. Before the congress, a countdown.
- **Schedule**: one day at a time, grouped by start time. Search across titles, speakers and
  rooms on all days, a track filter, and "starred in this room" to see only what the group picked.
  Tap a title for the abstract and a link to the talk in the Hub.
- **My picks**: your stars by day, with overlapping talks marked. **Share my picks with the
  room** (on by default) and **Post my picks to the chat** as a normal message.
- **Room**: what is popular among the people in the room, and each person's list with the
  talks you have in common.
- **About** (link in the footer): what the widget does, its version and where the source is.
- **Shared through the room itself**: no server of its own, no account, no tracking. Each
  person's picks are one room-state entry, in the same format as bitbetter's
  [shared conference schedule](https://github.com/bitbetterde/matrix-shared-conference-schedule),
  so both apps show the same picks.
- **Live schedule**: fetched from the CCC's API on load and every 15 minutes, with a copy built
  in, so it works offline and when the API is slow.
- **Set up room** shows an admin exactly what it changes before doing it, and offers Undo.
- Light and dark theme from the client; layouts from phone to desktop.

## Status of the new widget API

Matrix widgets are being reworked. Versions 0.1–0.2 of this widget also spoke the proposed new
API through toger5's [`matrix-widget-sdk`](https://github.com/toger5/matrix-widget-sdk) (see tag
`v0.2.2`). Since no client ships it yet, 0.3 speaks only today's `matrix-widget-api`; the
connection lives in one file (`src/widget.ts`), so the new API can come back there. Where things
stand (December 2026):

| Piece | Status |
|---|---|
| [MSC4411: Widget State Event](https://github.com/matrix-org/matrix-spec-proposals/pull/4411) (`m.widget`) | proposal, open |
| [MSC4412: Widget Base postMessage API](https://github.com/matrix-org/matrix-spec-proposals/pull/4412) | proposal, open |
| [element-web#35823](https://github.com/element-hq/element-web/pull/35823): MSC4412 widget host in Element Web | pull request, open |
| [`@matrix-widget-sdk/widget`](https://www.npmjs.com/package/@matrix-widget-sdk/widget) (Rust → wasm), used here | 0.1 |

Until a client ships the new host, the widget runs on the legacy path everywhere.

**Widgets Working Group.** The Matrix.org Foundation's
[Widgets Working Group](https://matrix.org/foundation/working-groups/widgets/) moves the widget
API, its MSCs, tooling and documentation forward: a monthly meeting, a "widget clinic" in
between, and the room
[#widgets-working-group:matrix.org](https://matrix.to/#/#widgets-working-group:matrix.org).
It was announced in
[This Week in Matrix, 2026-11-06](https://matrix.org/blog/2026/11/06/this-week-in-matrix-2026-11-06/)
and presented in Matrix Live S13E19
([TWIM 2026-12-11](https://matrix.org/blog/2026/12/11/this-week-in-matrix-2026-12-11/)).
Feedback from this widget on the new API goes there.

## Which clients run it

| Client | |
|---|---|
| Element Web / Desktop | yes, everything (tested against a mock of its widget API) |
| [Marcade Player](https://marcade.store) | yes; no **Set up room** (it cannot ask for a new permission later), reads the newest 1000 events |
| [Commet](https://commet.chat) 0.5+, Vommet | have Widgets API support since autumn 2026 (TWIM 2026-09-25, 2026-10-16); not tested yet |
| Element X, classic Element Android/iOS, FluffyChat, Nheko | no room widgets (Element X only runs Element Call); open the link in the phone's browser instead |
| Cinny | runs Element Call as a widget, no general room widgets |
| Robrix | widget support planned, as a testbed of the Widgets WG (TWIM 2026-12-18) |

In a browser without a client the page is a demo; embedded with every permission refused it is a
personal Fahrplan whose stars stay in that browser.

## Where the data comes from

The schedule is fetched from `https://api.events.ccc.de/congress/2026/schedule.json`
(the export behind the Fahrplan; CORS open, no credentials) on load and every 15
minutes. A copy is built into the bundle (`src/data/schedule.json`,
`pnpm snapshot` to refresh it), so the widget works offline and before the
fetch answers. The CSP allows that one origin and nothing else; speaker avatars
are not loaded.

## How picks are shared

Your stars always live in this browser (localStorage). When sharing is on, the whole list goes
to the room as room state, in the format of bitbetter's
[shared conference schedule](https://github.com/bitbetterde/matrix-shared-conference-schedule):

```json
{ "type": "de.bitbetter.conference_schedule.selection", "state_key": "@you:example.org",
  "content": { "favorites": ["<talk guid>", "…"] } }
```

The state key is your own user id: the spec rejects a state key that starts with `@` and is not
the sender, so nobody can overwrite your list (and the widget ignores any that slipped by). It is
current for everyone, however old, without reading history. A room that shares picks carries
`de.bitbetter.conference_schedule.config` (`{ "schedule_url": "…" }`, state key empty), which is
how bitbetter's standalone app finds it.

Sending the selection needs its power level, by default the state level (50; 100 in moderated
rooms). **Set up room** (shown to admins) first explains what it changes, then lowers that one
level to the members' default and adds the config entry; **Undo** puts the level back. It asks
for these permissions separately (MSC2974, in Element; the Player cannot ask twice). By hand:
`/devtools` → Explore room state → `m.room.power_levels` → Edit → add
`"de.bitbetter.conference_schedule.selection": 0` under `events`.

Until a room is set up, stars stay in the browser; the widget says so and points to **Post my
picks**. They go out by themselves once members may share. Turning sharing off sends an empty
list. If your list in the room is newer than the browser's (another device, or bitbetter's app),
the widget takes it.

## Permissions

| Capability | Why |
|---|---|
| `io.element.requires_client` | useless outside a client |
| `send.state_event:de.bitbetter.conference_schedule.selection#<your user id>` | your own list, under your own id only |
| `receive.state_event:de.bitbetter.conference_schedule.selection` | everyone's lists |
| `receive.state_event:de.bitbetter.conference_schedule.config` | whether the room is set up for sharing |
| `receive.state_event:m.room.member` | names for the people who starred a talk |
| `receive.state_event:m.room.power_levels`, `receive.state_event:m.room.create` | whether you may share or set up the room (creators of a v12 room are not in the power levels) |
| `send.event:m.room.message#m.text` | Post my picks to the chat |
| `send.state_event:m.room.power_levels`, `send.state_event:de.bitbetter.conference_schedule.config` | only on **Set up room**, asked separately |

Refuse all of them and it is a personal Fahrplan with stars in the browser.

## URL parameters (fragment)

`#/?userId=$matrix_user_id&theme=$org.matrix.msc2873.client_theme` is what the
store's `/addwidget` line appends. Without `userId` the widget learns your id
from the echo of its first send. Also: `view=now|day|mine|room`, and
`now=2026-12-28T14:00:00+01:00` to pretend it is another time (demos, tests).
Opened outside a client it runs as a demo with four made-up people.

## Where it is hosted

- `https://marcade.store/apps/de.minagawa.40c3-fahrplan/<version>/` (and `latest/`): the
  Marcade store, released through its catalog.
- `https://40c3-widget.datanauten.de/`: always the newest store release, through a small nginx
  in front of the store that serves exactly that one directory and rejects dot segments and
  encoded slashes in the path
  ([`deploy/40c3-widget.datanauten.de.yaml`](deploy/40c3-widget.datanauten.de.yaml),
  `oc -n marcade apply -f …`). It is the widget's own origin: unlike `marcade.store/apps/…`, no
  other store app shares it. To add it to a room in Element:

  ```
  /addwidget https://40c3-widget.datanauten.de/#/?userId=$matrix_user_id&theme=$org.matrix.msc2873.client_theme
  ```

## Develop

```bash
pnpm install
pnpm dev            # http://localhost:5173 (demo mode)
pnpm check && pnpm test
pnpm test:e2e       # build + Playwright against a mock client (test/e2e/index.html)
pnpm snapshot       # refresh the built-in schedule
node scripts/shoot.mjs  # screenshots of the demo into shots/
```

## Security

A review on 2026-12-21 led to these protections (tests in `test/e2e/widget.spec.ts`):

- **Only the embedding client may talk to the widget.** matrix-widget-api does not check who
  sends a postMessage, so another widget in the room could have forged room state (for example
  power levels that "Set up room" would then write back). The widget drops every message that
  does not come from its parent window and, when known, its origin (`src/params.ts`).
- **Read-modify-write on fresh state.** "Set up room" and Undo re-read the power levels and
  change one entry.
- **Least privilege.** The widget may write only its own list (`…#<your user id>`); a list stored
  under someone else's id is ignored.
- **Untrusted data stays data.** Track colours must be plain hex, talk links https; "Post my
  picks" carries an empty `m.mentions`, so a title with "@room" pings nobody; colliding display
  names show the user id.
- **Stars per account.** A second Matrix account in the same browser does not publish the
  first one's stars.
- **The datanauten.de host** serves one directory only (see above), with HSTS and nosniff.

Known limits: all apps under `marcade.store/apps/` share one origin, so another store widget
open in the same room could read this widget's local storage; prefer
`https://40c3-widget.datanauten.de/`. Shared lists are room state: not encrypted, even in an
encrypted room, and old lists stay in the room's history.

## Design

Follows the [40C3 styleguide](https://events.ccc.de/congress/2026/infos/styleguide/) (CC0):
Jersey 10 for headings, Hack for text, the key colours `#75B54B`, `#DFEED5`, `#031202` with
the eleven subcolours for avatars, and the square framed boxes of its "Interfaces" pages, in a
dark and a light variant. The fonts are bundled in `src/fonts/` with their licences (Jersey 10:
SIL OFL 1.1; Hack: MIT, subset to Latin), because the CSP allows fonts from the widget's own
origin only.

## License

AGPL-3.0-or-later. Schedule data © the speakers and the CCC, as published on the
Fahrplan.
