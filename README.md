# 40C3 Fahrplan

A Matrix widget with the schedule of the 40th Chaos Communication Congress
(27–30 December 2026), for a room of people who go together. Star the
talks you want to see, see what everyone else in the room starred, and post
your list to the chat. Unofficial; data from
[fahrplan.events.ccc.de](https://fahrplan.events.ccc.de/congress/2026/fahrplan/).

## Views

- **Now**: per stage, the talk running now (with a progress bar) and the next
  one, and your next picks on top. Before the congress, a countdown.
- **Schedule**: one day at a time, grouped by start time; search over titles,
  speakers and rooms (across all days), a track filter, and "starred in this
  room" to see only what the group picked. Tap a title for the abstract,
  description and a link to the talk's Hub page.
- **My picks**: your stars by day, with overlaps marked; **Share my picks with
  the room** (on by default) and **Post my picks to the chat**.
- **Room**: what is popular among the people in the room, and each person's
  list with the talks you have in common.

Small coloured dots on a talk show who in the room starred it.

All times are the congress' time zone (Europe/Berlin), whatever the viewer's is.

## Two widget APIs

The widget speaks both, and picks the one the host speaks:

| | new: MSC4411 + MSC4412 | legacy: matrix-widget-api |
|---|---|---|
| hosts | MSC4411 clients (Element Web with [element-web#35823](https://github.com/element-hq/element-web/pull/35823), toger5's [widget-host](https://github.com/toger5/matrix-widget-sdk/tree/main/packages/widget-host)) | Element Web/Desktop today, the Marcade Player, the MSC4412 compat wrapper |
| detected by | no `widgetId` in the URL (MSC4411 hosts load the bare URL) | `widgetId` / `parentUrl` appended by the host |
| library | [`@matrix-widget-sdk/widget`](https://github.com/toger5/matrix-widget-sdk) (Rust → wasm, ~180 kB gzipped, loaded only on this path) | `matrix-widget-api` |
| who am I | `get_matrix_context` | `userId=$matrix_user_id` in the URL, else the echo of the first send |
| room state | pushed with `update_state` on grant and on change | `read_events` + `update_state` |
| older picks | `read_timeline` through the client's cache, then `paginate_timeline` (up to 40 pages) | one `read_events` of the newest ≤1000 events (Element: what it has loaded) |

`src/bridge.ts` is the one interface the rest of the widget uses; `bridge-msc4412.ts` and
`bridge-legacy.ts` implement it. An `m.widget` event for an MSC4411 client:

```json
{ "type": "m.widget", "state_key": "40c3-fahrplan",
  "content": { "name": "40C3 Fahrplan", "url": "https://marcade.store/apps/de.minagawa.40c3-fahrplan/0.1.0/", "uses_widget_api": true } }
```

On the new API the iframe starts strict; the widget asks for the `allow-popups` sandbox tokens
(webview capabilities) so "Open in the Hub" can open a tab. The host applies them by loading the
widget once more.

## Where the data comes from

The schedule is fetched from `https://api.events.ccc.de/congress/2026/schedule.json`
(the export behind the Fahrplan; CORS open, no credentials) on load and every 15
minutes. A copy is built into the bundle (`src/data/schedule.json`,
`pnpm snapshot` to refresh it), so the widget works offline and before the
fetch answers. The CSP allows that one origin and nothing else; speaker avatars
are not loaded.

## How favourites are shared

Your stars always live in this browser (localStorage). When sharing is on, the
whole list goes to the room as one event of type
`de.minagawa.fahrplan.favourites`:

```json
{ "conference": "40c3", "talks": ["<event guid>", "…"], "updated": 1766830000000 }
```

The newest list per person wins. It is sent one of two ways:

| Route | When | Who sees it |
|---|---|---|
| **Room state**, `state_key` = your user id | you may send that state type (moderators; everyone after **Set up room**) | everyone, for good; the spec rejects a state key that starts with `@` and is not the sender, so nobody can overwrite your list. Cleartext to the server. |
| **Timeline event** | otherwise; any member may | everyone while it is in recent history (Element: what it has loaded; the Player: the newest 1000 events). Encrypted in an E2EE room. |

**Set up room** (Room tab, shown to admins) lowers the power level of
`de.minagawa.fahrplan.favourites` to the members' level, so everyone's list
becomes durable state. It is the only room setting the widget changes, and it
asks for that permission separately (MSC2974; in Element only, the Player
cannot renegotiate).

Turning sharing off sends an empty list; your stars stay in the browser. If
your list in the room is newer than the browser's (another device), the widget
takes it.

## Permissions

Legacy strings below; the MSC4412 ones are the same set in the new naming
(`widget:org.matrix.mscXXXX.send_event.state:de.minagawa.fahrplan.favourites`, `…read_timeline:…`,
`…paginate_timeline`, `host:…update_state:…`, `host:…forward_event.timeline:…`,
`host:…notify_timeline_update`, `host:…update_theme`, `widget:…get_matrix_context`, the two
`webview:…sandbox:allow-popups*`), listed in `src/bridge-msc4412.ts`.

| Capability | Why |
|---|---|
| `io.element.requires_client` | useless outside a client |
| `send.state_event:de.minagawa.fahrplan.favourites` | your list as durable room state |
| `receive.state_event:de.minagawa.fahrplan.favourites` | everyone's durable lists |
| `send.event:de.minagawa.fahrplan.favourites` | your list as a timeline event, when you may not write the state |
| `receive.event:de.minagawa.fahrplan.favourites` | others' recent lists |
| `receive.state_event:m.room.member` | names for the people who starred a talk |
| `receive.state_event:m.room.power_levels` | which route your list takes; whether to offer Set up room |
| `send.event:m.room.message#m.text` | Post my picks to the chat |
| `send.state_event:m.room.power_levels` | only on **Set up room**, asked separately |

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
- `https://40c3-widget.datanauten.de/`: always the newest store release, through one
  OpenShift Route on the store's Service that rewrites into `latest/`
  ([`deploy/route-40c3-widget.datanauten.de.yaml`](deploy/route-40c3-widget.datanauten.de.yaml),
  applied with `oc -n marcade apply -f …`). To add it to a room in Element:

  ```
  /addwidget https://40c3-widget.datanauten.de/#/?userId=$matrix_user_id&theme=$org.matrix.msc2873.client_theme
  ```

## Develop

```bash
pnpm install
pnpm dev            # http://localhost:5173 (demo mode)
pnpm check && pnpm test
pnpm test:e2e       # build + Playwright: a legacy mock client (test/e2e/index.html) and an
                    # MSC4412 client on toger5's real driver + InMemoryBackend (test/e2e/msc4412)
pnpm snapshot       # refresh the built-in schedule
node scripts/shoot.mjs  # screenshots of the demo into shots/
```

## License

AGPL-3.0-or-later. Schedule data © the speakers and the CCC, as published on the
Fahrplan.
