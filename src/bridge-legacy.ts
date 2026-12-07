/*
 * The legacy widget API (matrix-widget-api): Element Web/Desktop and the Marcade Player today,
 * and the MSC4412 compat wrapper. Reads state with read_events, history with one read_events of
 * the favourites type (the host decides how far back: Element its loaded timeline, the Player
 * the newest ≤1000 events).
 */
import type { Capability } from "matrix-widget-api";
import type { Bridge, Handlers } from "./bridge";
import { FAV_TYPE, type RoomEvent } from "./favs";
import type { Params } from "./params";
import { CAPABILITIES, SETUP_CAPABILITY, SHARING, connect } from "./widget-connect";

export async function connectLegacy(params: Params, handlers: Handlers): Promise<Bridge | null> {
    const conn = await connect(params, {
        onState: (events) => handlers.onEvents(events as unknown as RoomEvent[]),
        onEvent: (event) => handlers.onEvents([event as unknown as RoomEvent]),
        onTheme: (name) => handlers.onTheme?.(name.startsWith("dark") ? "dark" : "light"),
    });
    if (!conn) return null;
    const { api, approved } = conn;
    const has = (c: string) => approved.includes(c as Capability);
    const unset = (v: string | null) => (v && !v.startsWith("$") ? v : null);

    return {
        protocol: "legacy",
        me: unset(params.get("matrix_user_id")) ?? unset(params.get("userId")),
        can: {
            readShared: SHARING.some(has),
            sendFav: approved.some((c) => c.endsWith(`send.event:${FAV_TYPE}`) || c.endsWith(`send.state_event:${FAV_TYPE}`)),
            sendFavState: has(CAPABILITIES[1]),
            post: approved.some((c) => c.endsWith("send.event:m.room.message#m.text")),
        },
        async start() {
            const read = async (p: Promise<unknown>) => handlers.onEvents(((await p.catch(() => [])) ?? []) as RoomEvent[]);
            await read(api.readStateEvents("m.room.member"));
            await read(api.readStateEvents("m.room.power_levels"));
            await read(api.readStateEvents(FAV_TYPE));
            handlers.onHistory?.("reading");
            await read(api.readRoomEvents(FAV_TYPE, 1000));
            // The host does not say whether that was everything.
            handlers.onHistory?.("partial");
        },
        async sendState(type, stateKey, content) {
            return (await api.sendStateEvent(type, stateKey, content)).event_id;
        },
        async sendEvent(type, content) {
            return (await api.sendRoomEvent(type, content)).event_id;
        },
        async requestSetup() {
            const answer = new Promise<boolean>((resolve) => {
                const timer = setTimeout(() => resolve(false), 120_000);
                api.once("action:notify_capabilities", (ev: CustomEvent<{ data: { approved?: string[] } }>) => {
                    clearTimeout(timer);
                    resolve(!!ev.detail.data.approved?.includes(SETUP_CAPABILITY));
                });
            });
            // MSC2974: Element asks the user once more; the Player cannot renegotiate.
            api.requestCapabilities([SETUP_CAPABILITY]);
            await api.updateRequestedCapabilities();
            return answer;
        },
    };
}
