/*
 * The legacy widget API (matrix-widget-api): Element Web/Desktop and the Marcade Player today,
 * and the MSC4412 compat wrapper. Reads state with read_events, history with one read_events of
 * the favourites type (the host decides how far back: Element its loaded timeline, the Player
 * the newest ≤1000 events).
 */
import { EventDirection, MatrixCapabilities, type Capability } from "matrix-widget-api";
import type { Bridge, Handlers } from "./bridge";
import { FAV_TYPE, type RoomEvent } from "./favs";
import type { Params } from "./params";
import { CAPABILITIES, SETUP_CAPABILITY, SHARING, WIDGETS_TYPE, connect, selfCapability } from "./widget-connect";

/** Asks for more capabilities after the handshake (MSC2974); resolves with what the host approved. */
function renegotiateWith(api: import("matrix-widget-api").WidgetApi) {
    return async (caps: Capability[]): Promise<string[]> => {
        const answer = new Promise<string[]>((resolve) => {
            const timer = setTimeout(() => resolve([]), 120_000);
            api.once("action:notify_capabilities", (ev: CustomEvent<{ data: { approved?: string[] } }>) => {
                clearTimeout(timer);
                resolve(ev.detail.data.approved ?? []);
            });
        });
        // Element asks the user once more; the Player cannot renegotiate (throws or never answers).
        api.requestCapabilities(caps);
        try {
            await api.updateRequestedCapabilities();
        } catch {
            return [];
        }
        return answer;
    };
}

export async function connectLegacy(params: Params, handlers: Handlers): Promise<Bridge | null> {
    const conn = await connect(params, {
        onState: (events) => handlers.onEvents(events as unknown as RoomEvent[]),
        onEvent: (event) => handlers.onEvents([event as unknown as RoomEvent]),
        onTheme: (name) => handlers.onTheme?.(name.startsWith("dark") ? "dark" : "light"),
    });
    if (!conn) return null;
    const { api, approved, widgetId } = conn;
    const renegotiate = renegotiateWith(api);
    const has = (c: string) => approved.includes(c as Capability);
    const unset = (v: string | null) => (v && !v.startsWith("$") ? v : null);

    const readSelf = async () => {
        if (!has(selfCapability(EventDirection.Receive, widgetId))) return null;
        const events = (await api.readStateEvents(WIDGETS_TYPE, undefined, widgetId).catch(() => [])) ?? [];
        const own = events.find((e) => e.state_key === widgetId && e.type === WIDGETS_TYPE);
        return own?.content && Object.keys(own.content).length ? { id: widgetId, content: own.content as Record<string, unknown> } : null;
    };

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
            return (await renegotiate([SETUP_CAPABILITY])).includes(SETUP_CAPABILITY);
        },
        readSelf,
        async readState(type) {
            return ((await api.readStateEvents(type).catch(() => [])) ?? []) as unknown as RoomEvent[];
        },
        async fixSelf(name, avatar, accept) {
            const send = selfCapability(EventDirection.Send, widgetId);
            const upload = MatrixCapabilities.MSC4039UploadFile as Capability;
            const got = await renegotiate([send, upload]);
            if (!got.includes(send)) return false;
            // Read again: the prompt may have been open for minutes.
            const fresh = await readSelf();
            if (!fresh || !accept(fresh.content)) return false;
            const next: Record<string, unknown> = { ...fresh.content, name };
            if (got.includes(upload)) {
                try {
                    next.avatar_url = (await api.uploadFile(await avatar())).content_uri;
                } catch {
                    /* the name alone is still worth fixing */
                }
            }
            await api.sendStateEvent(WIDGETS_TYPE, widgetId, next);
            return true;
        },
    };
}
