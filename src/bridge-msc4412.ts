/*
 * The new widget API: MSC4411 (`m.widget` state event) and MSC4412 (JSON actions over
 * postMessage), through toger5's @matrix-widget-sdk/widget (Rust → wasm).
 *
 * Differences that matter here:
 *  - Capabilities are `source:action[.modifier][:data]` and widget-initiated; the answer is
 *    `update_capabilities` (onCapabilitiesChanged), always the full list.
 *  - No read of room state: the host pushes the current state set of every type we hold
 *    `host:…update_state:<type>` for, right after the grant, and again on every change.
 *  - History with a cursor: read_timeline walks the client's timeline cache, paginate_timeline
 *    asks the client to fetch older events, notify_timeline_update says when they are there.
 *    So older favourites lists are found, not only recent ones.
 *  - Who and where come from get_matrix_context, not from URL templates (MSC4411 drops them).
 *  - The widget iframe starts strict (`allow-scripts allow-same-origin`); links that open the
 *    talk's page in a new tab need the popup sandbox tokens as webview capabilities.
 */
import init, { WidgetApi } from "@matrix-widget-sdk/widget";
import type { Bridge, Handlers } from "./bridge";
import { FAV_TYPE, type RoomEvent } from "./favs";
import { onlyFromParent, type Params } from "./params";

const NS = "org.matrix.mscXXXX"; // actions without an MSC of their own yet (see the SDK's parity.md)

export const CAP = {
    sendFavState: `widget:${NS}.send_event.state:${FAV_TYPE}`,
    sendFav: `widget:${NS}.send_event.timeline:${FAV_TYPE}`,
    post: `widget:${NS}.send_event.timeline:m.room.message#m.text`,
    readFav: `widget:${NS}.read_timeline:${FAV_TYPE}`,
    paginate: `widget:${NS}.paginate_timeline`,
    liveFav: `host:${NS}.forward_event.timeline:${FAV_TYPE}`,
    stateFav: `host:${NS}.update_state:${FAV_TYPE}`,
    stateMember: `host:${NS}.update_state:m.room.member`,
    statePower: `host:${NS}.update_state:m.room.power_levels`,
    timelineUpdate: `host:${NS}.notify_timeline_update`,
    theme: `host:${NS}.update_theme`,
    context: `widget:${NS}.get_matrix_context`,
    popups: `webview:${NS}.sandbox:allow-popups`,
    popupsEscape: `webview:${NS}.sandbox:allow-popups-to-escape-sandbox`,
    setup: `widget:${NS}.send_event.state:m.room.power_levels`,
} as const;

/** Everything but the setup capability, asked for before notify_ready. */
export const MSC4412_CAPABILITIES: string[] = Object.entries(CAP)
    .filter(([k]) => k !== "setup")
    .map(([, v]) => v);

const PAGE = 100;
const MAX_PAGINATIONS = 40; // a congress room's history, without walking a decade-old room to its start
/** Every read_timeline call, cache pages included: a host that never runs dry cannot loop us. */
const MAX_READS = 400;
const ANSWER_MS = 60_000; // a human may be answering the capability prompt

function themeOf(t: unknown): "light" | "dark" | null {
    const name = typeof t === "string" ? t : (t as { name?: string; kind?: string } | null)?.name ?? (t as { kind?: string } | null)?.kind;
    if (typeof name !== "string") return null;
    return name.toLowerCase().includes("dark") ? "dark" : name.toLowerCase().includes("light") ? "light" : null;
}

export async function connectMsc4412(params: Params, handlers: Handlers): Promise<Bridge | null> {
    await init(); // the wasm sits next to the module; Vite emits it (new URL(…, import.meta.url))
    const parentOrigin = (() => {
        try {
            const p = params.get("parentUrl");
            if (p) return new URL(p).origin;
            return document.referrer ? new URL(document.referrer).origin : null;
        } catch {
            return null;
        }
    })();
    onlyFromParent(parentOrigin && parentOrigin !== "null" ? parentOrigin : null);
    const api = WidgetApi.connectToParent(parentOrigin && parentOrigin !== "null" ? parentOrigin : "*");

    let allowed: string[] = [];
    let answered: () => void = () => undefined;
    const firstAnswer = new Promise<void>((r) => (answered = r));
    const waiters: ((allowed: string[]) => void)[] = [];
    api.onCapabilitiesChanged((list: string[]) => {
        allowed = Array.isArray(list) ? list : [];
        answered();
        for (const w of waiters.splice(0)) w(allowed);
    });
    api.onStateUpdate((state: RoomEvent[]) => handlers.onEvents(Array.isArray(state) ? state : []));
    api.onEvent((event: RoomEvent) => event && handlers.onEvents([event]));
    api.onThemeChange((t: unknown) => {
        const theme = themeOf(t);
        if (theme) handlers.onTheme?.(theme);
    });

    // History: the newest page from the cache, then older pages, paginating when the cache runs out.
    let oldest: string | undefined;
    let restarts = 0;
    let paginationDone: (() => void) | null = null;
    api.onTimelineUpdate((u: { pagination?: { status?: string }; reset?: boolean } | null) => {
        if (u?.reset) oldest = undefined;
        if (u?.pagination?.status && u.pagination.status !== "paginating") paginationDone?.();
    });
    const readPage = async (): Promise<{ events: RoomEvent[]; pagination: string }> => {
        try {
            const r = (await api.readTimeline({ from: oldest, limit: PAGE, filter: [{ type: FAV_TYPE }] })) as { events?: RoomEvent[]; pagination?: string };
            return { events: r.events ?? [], pagination: r.pagination ?? "idle" };
        } catch (e) {
            // The cursor was dropped from the cache (`event_not_cached`): start over from the newest.
            if (oldest && restarts++ < 3 && /not_cached/.test(String((e as { code?: string })?.code ?? e))) {
                oldest = undefined;
                return readPage();
            }
            throw e;
        }
    };
    const readHistory = async (): Promise<void> => {
        if (!allowed.includes(CAP.readFav)) return;
        handlers.onHistory?.("reading");
        let paginations = 0;
        for (let reads = 0; ; reads++) {
            if (reads >= MAX_READS) return handlers.onHistory?.("partial");
            const { events, pagination } = await readPage();
            if (events.length) {
                handlers.onEvents(events);
                oldest = events[events.length - 1].event_id;
            }
            if (events.length === PAGE) continue; // maybe more in the cache
            if (pagination === "start_reached") return handlers.onHistory?.("done");
            if (!allowed.includes(CAP.paginate) || paginations >= MAX_PAGINATIONS) return handlers.onHistory?.("partial");
            paginations++;
            const done = new Promise<void>((r) => (paginationDone = r));
            const status = (await api.paginateTimeline(PAGE)) as { pagination?: string } | string;
            const s = typeof status === "string" ? status : status?.pagination;
            if (s === "start_reached") {
                paginationDone = null;
                continue; // read what is left, then stop on start_reached
            }
            await Promise.race([done, new Promise((r) => setTimeout(r, 30_000))]);
            paginationDone = null;
        }
    };

    await api.requestCapabilities(MSC4412_CAPABILITIES);
    await api.notifyReady();
    await Promise.race([firstAnswer, new Promise((r) => setTimeout(r, ANSWER_MS))]);

    let me: string | null = null;
    if (allowed.includes(CAP.context)) {
        try {
            const ctx = (await api.getMatrixContext()) as { user_id?: string };
            me = ctx?.user_id ?? null;
        } catch {
            /* the controller learns it from the echo of the first send */
        }
    }

    const has = (c: string) => allowed.includes(c);
    const bridge: Bridge = {
        protocol: "msc4412",
        me,
        can: {
            readShared: has(CAP.readFav) || has(CAP.stateFav) || has(CAP.liveFav),
            sendFav: has(CAP.sendFav) || has(CAP.sendFavState),
            sendFavState: has(CAP.sendFavState),
            post: has(CAP.post),
        },
        async start() {
            // State arrived (and keeps arriving) as update_state; read the history in the background.
            void readHistory().catch(() => handlers.onHistory?.("partial"));
        },
        async sendState(type, stateKey, content) {
            return ((await api.sendStateEvent(type, stateKey, content)) as { event_id?: string })?.event_id;
        },
        async sendEvent(type, content) {
            return ((await api.sendEvent(type, content)) as { event_id?: string })?.event_id;
        },
        async requestSetup() {
            if (has(CAP.setup)) return true;
            const answer = new Promise<boolean>((resolve) => {
                const timer = setTimeout(() => resolve(false), 120_000);
                waiters.push((list) => {
                    clearTimeout(timer);
                    resolve(list.includes(CAP.setup));
                });
            });
            await api.requestCapabilities([CAP.setup]);
            return answer;
        },
    };
    // Keep `can` current when the host grants or takes away later (e.g. after setup).
    waiters.push(function track(list) {
        bridge.can = {
            readShared: list.includes(CAP.readFav) || list.includes(CAP.stateFav) || list.includes(CAP.liveFav),
            sendFav: list.includes(CAP.sendFav) || list.includes(CAP.sendFavState),
            sendFavState: list.includes(CAP.sendFavState),
            post: list.includes(CAP.post),
        };
        waiters.push(track);
    });
    return bridge;
}
