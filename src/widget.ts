/*
 * The link to the room over matrix-widget-api, as Element Web/Desktop and the Marcade Player
 * speak it. Everything here exists because of a specific host behaviour; the comments say which.
 */
import {
    EventDirection,
    MatrixCapabilities,
    WidgetApi,
    WidgetApiToWidgetAction,
    WidgetEventCapability,
    type Capability,
    type IWidgetApiRequest,
} from "matrix-widget-api";
import { onlyFromParent, type Params } from "./params";
import { CONFIG_TYPE, SELECTION_TYPE, type RoomEvent } from "./room";

const state = (dir: EventDirection, type: string, key?: string) => WidgetEventCapability.forStateEvent(dir, type, key).raw as Capability;
const RECEIVE = [SELECTION_TYPE, CONFIG_TYPE, "m.room.member", "m.room.power_levels", "m.room.create"];

export function capabilities(me: string | null): Capability[] {
    return [
        // Useless outside a client. Auto-granted by Element and the Player; hides "pop out".
        MatrixCapabilities.RequiresClient,
        // My own list only: the state key is pinned to my user id.
        state(EventDirection.Send, SELECTION_TYPE, me ?? undefined),
        // Everyone's lists, whether the room shares picks, names, who may do what (and who created
        // the room: creators of a v12 room are not in the power levels).
        ...RECEIVE.map((t) => state(EventDirection.Receive, t)),
        // "Post my picks": a plain message, for people without the widget.
        WidgetEventCapability.forRoomMessageEvent(EventDirection.Send, "m.text").raw as Capability,
    ];
}

/** Asked for only when an admin confirms "Set up room" (MSC2974: Element asks once more). */
export const SETUP = [state(EventDirection.Send, "m.room.power_levels"), state(EventDirection.Send, CONFIG_TYPE)];

export interface Room {
    me: string | null;
    can: { read: boolean; write: boolean; post: boolean };
    readState(type: string): Promise<RoomEvent[]>;
    sendState(type: string, stateKey: string, content: Record<string, unknown>): Promise<string | undefined>;
    sendMessage(content: Record<string, unknown>): Promise<string | undefined>;
    /** Resolves with whether the host granted all of SETUP. */
    requestSetup(): Promise<boolean>;
}

/**
 * Null when not framed by a client (demo). Otherwise resolves once the host has answered the
 * capability request, or after a minute, because some hosts never negotiate.
 */
export async function connectRoom(params: Params, onEvents: (e: RoomEvent[]) => void, onTheme: (t: "light" | "dark") => void): Promise<Room | null> {
    const widgetId = params.get("widgetId") ?? params.get("matrix_widget_id");
    if (!widgetId || window.parent === window) return null;
    // Element Desktop frames widgets from vector://vector, whose origin is the string "null".
    let origin: string | null = null;
    try {
        const o = new URL(params.get("parentUrl") ?? "").origin;
        origin = o !== "null" ? o : null;
    } catch {
        /* unknown */
    }
    const unset = (v: string | null) => (v && !v.startsWith("$") ? v : null);
    const me = unset(params.get("matrix_user_id")) ?? unset(params.get("userId"));

    onlyFromParent(origin);
    const api = new WidgetApi(widgetId, origin);
    // All before start(): the Player cannot renegotiate later.
    const caps = capabilities(me);
    for (const c of caps) api.requestCapability(c);

    const ack = (ev: CustomEvent<IWidgetApiRequest>) => {
        ev.preventDefault();
        api.transport.reply(ev.detail, {});
    };
    // State changes. The Player delivers custom state types as send_event, so take both.
    api.on(`action:${WidgetApiToWidgetAction.UpdateState}`, (ev: CustomEvent<IWidgetApiRequest>) => {
        ack(ev);
        onEvents(((ev.detail.data as { state?: RoomEvent[] }).state ?? []) as RoomEvent[]);
    });
    api.on(`action:${WidgetApiToWidgetAction.SendEvent}`, (ev: CustomEvent<IWidgetApiRequest>) => {
        ack(ev);
        onEvents([ev.detail.data as unknown as RoomEvent]);
    });
    api.on(`action:${WidgetApiToWidgetAction.ThemeChange}`, (ev: CustomEvent<IWidgetApiRequest>) => {
        ack(ev);
        onTheme(String((ev.detail.data as { name?: string }).name ?? "").startsWith("dark") ? "dark" : "light");
    });
    api.on(`action:${WidgetApiToWidgetAction.LanguageChange}`, ack);
    api.on(`action:${WidgetApiToWidgetAction.WidgetConfig}`, ack);
    api.transport.timeoutSeconds = 30; // a human may be answering a dialog on the other side

    // hasCapability() answers with the *requested* list until notified: read the approved set.
    let approved: string[] = [];
    const notified = () =>
        new Promise<string[]>((resolve) => {
            const timer = setTimeout(() => resolve([]), 120_000);
            api.once("action:notify_capabilities", (ev: CustomEvent<IWidgetApiRequest>) => {
                clearTimeout(timer);
                resolve((ev.detail.data as { approved?: string[] }).approved ?? []);
            });
        });
    const first = notified().then((a) => (approved = a));
    api.start();
    api.sendContentLoaded().catch(() => undefined);
    await Promise.race([first, new Promise((r) => setTimeout(r, 60_000))]);

    const has = (c: string) => approved.includes(c);
    return {
        me,
        can: { read: has(caps[2]), write: has(caps[1]), post: has(caps[caps.length - 1]) },
        async readState(type) {
            return ((await api.readStateEvents(type).catch(() => [])) ?? []) as unknown as RoomEvent[];
        },
        async sendState(type, key, content) {
            return (await api.sendStateEvent(type, key, content)).event_id;
        },
        async sendMessage(content) {
            return (await api.sendRoomEvent("m.room.message", content)).event_id;
        },
        async requestSetup() {
            const answer = notified();
            api.requestCapabilities(SETUP);
            try {
                await api.updateRequestedCapabilities();
            } catch {
                return false; // the Player cannot renegotiate
            }
            const got = await answer;
            return SETUP.every((c) => got.includes(c));
        },
    };
}
