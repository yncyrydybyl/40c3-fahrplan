/*
 * The widget's link to the room, whichever protocol the host speaks.
 *
 *   msc4412  the new widget API (MSC4411 `m.widget` + MSC4412 postMessage protocol) through
 *            @matrix-widget-sdk/widget. Hosts load the bare widget URL; context comes from
 *            get_matrix_context. History is paged with read_timeline / paginate_timeline.
 *   legacy   matrix-widget-api, as Element and the Marcade Player speak it today. These hosts
 *            (and the MSC4412 compat wrapper) append `widgetId` and `parentUrl` to the URL.
 *
 * The controller only sees this interface.
 */
import type { RoomEvent } from "./favs";
import type { Params } from "./params";

export type Protocol = "msc4412" | "legacy";

export interface Handlers {
    /** State, history and live events, in any order; the models keep the newest. */
    onEvents(events: RoomEvent[]): void;
    onTheme?(theme: "light" | "dark"): void;
    /** Background history reading: running, or finished (and whether the room's start was reached). */
    onHistory?(status: "reading" | "done" | "partial"): void;
}

export interface Bridge {
    protocol: Protocol;
    /** The user id when the host told us (MSC4412 always; legacy only with `userId` in the URL). */
    me: string | null;
    /** What the host granted, in this widget's terms. */
    can: { readShared: boolean; sendFav: boolean; sendFavState: boolean; post: boolean };
    /** Reads what is there (state, history) and starts the live feed. */
    start(): Promise<void>;
    sendState(type: string, stateKey: string, content: Record<string, unknown>): Promise<string | undefined>;
    sendEvent(type: string, content: Record<string, unknown>): Promise<string | undefined>;
    /** Asks for the right to change power levels (only "Set up room"). Resolves with the answer. */
    requestSetup(): Promise<boolean>;
}

/**
 * Which protocol the host speaks, from how it loaded us: legacy hosts always add `widgetId`.
 * Null when the page is not embedded (demo).
 */
export function detectProtocol(params: Params): Protocol | null {
    if (window.parent === window) return null;
    if (params.get("widgetId") ?? params.get("matrix_widget_id")) return "legacy";
    if (params.get("protocol") === "legacy") return "legacy"; // escape hatch for odd hosts
    return "msc4412";
}

export async function connectBridge(params: Params, handlers: Handlers): Promise<Bridge | null> {
    const protocol = detectProtocol(params);
    if (!protocol) return null;
    // Only the protocol in use is downloaded: the new SDK is wasm (~570 kB).
    if (protocol === "msc4412") return (await import("./bridge-msc4412")).connectMsc4412(params, handlers);
    return (await import("./bridge-legacy")).connectLegacy(params, handlers);
}
