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
import { connectLegacy } from "./bridge-legacy";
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
    /**
     * Our own widget event, where the host lets us read it (legacy hosts only): its id and content.
     * Null when unknown.
     */
    readSelf?(): Promise<{ id: string; content: Record<string, unknown> } | null>;
    /**
     * Rewrites our own widget event with `name` (and, if the host lets us upload, `avatar` as
     * avatar_url), keeping everything else. Asks the user for exactly that permission first,
     * then re-reads the event and writes only if `accept` still approves of it (an admin may
     * have changed it while the prompt was open). False when refused or not accepted.
     */
    fixSelf?(name: string, avatar: () => Promise<Blob>, accept: (content: Record<string, unknown>) => boolean): Promise<boolean>;
    /** Fresh room state of one type straight from the host (legacy), for read-modify-write. */
    readState?(type: string): Promise<RoomEvent[]>;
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
    // The new SDK is wasm (~570 kB), so it is only downloaded when a host speaks it.
    if (protocol === "msc4412") return (await import("./bridge-msc4412")).connectMsc4412(params, handlers);
    // The legacy bridge is imported statically on purpose. Element sends its one `capabilities`
    // request the moment the iframe fires `load` and never repeats it; matrix-widget-api only
    // answers once start() has run. A dynamic import here finished after `load` on app.element.io,
    // the request went unanswered, and the widget ended up with no capabilities and no prompt.
    // Static imports run before `load`, so start() is listening in time.
    return connectLegacy(params, handlers);
}
