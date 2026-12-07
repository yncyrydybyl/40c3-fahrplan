/*
 * An MSC4411/MSC4412 client for the e2e tests, built on toger5's real host driver
 * (@matrix-widget-sdk/host: WidgetHostDriver + InMemoryBackend). The widget is an `m.widget`
 * state event with the bare widget URL, as an MSC4411 client loads it.
 *
 * Drive it from Playwright with window.__TEST_FIXTURE__ = {
 *   widgetUrl: "http://localhost:4196/index.html#/?…",
 *   userId, roomId,
 *   events: [ client-format events ],   // injected into the backend before the widget starts
 *   deny: ["widget:…"],                  // capabilities the "user" refuses (prefix match)
 *   denyAll: true,
 * };
 * and inspect window.__host: { requested[], state(), timeline(), resolvePagination(events, startReached),
 * pendingPagination(), inject(event) }.
 */
import {
    InMemoryBackend,
    WidgetHostDriver,
    matrixEventFromJson,
    matrixEventToJson,
    parseWidgetStateEvent,
    uniffiInitAsync,
    type EmbedOptions,
    type WidgetHostPlatform,
} from "@matrix-widget-sdk/host";

type Json = Record<string, unknown>;
const fixture = ((window as unknown as { __TEST_FIXTURE__?: Json }).__TEST_FIXTURE__ ?? {}) as {
    widgetUrl: string;
    userId?: string;
    roomId?: string;
    events?: Json[];
    deny?: string[];
    denyAll?: boolean;
};

await uniffiInitAsync();
const roomId = fixture.roomId ?? "!room:example.org";
const userId = fixture.userId ?? "@me:example.org";
const backend = new InMemoryBackend(roomId, userId);
const toEvent = (e: Json) => matrixEventFromJson(JSON.stringify({ room_id: roomId, ...e }));
const fromEvent = (e: unknown) => JSON.parse(matrixEventToJson(e as never)) as Json;
for (const e of fixture.events ?? []) backend.inject(toEvent(e));

const requested: string[][] = [];
let iframe: HTMLIFrameElement | undefined;
let widgetOrigin = "";
const platform: WidgetHostPlatform = {
    loadIframe: ({ url, origin, sandbox, allow }) => {
        iframe?.remove();
        iframe = Object.assign(document.createElement("iframe"), { src: url, allow });
        iframe.setAttribute("sandbox", sandbox);
        widgetOrigin = origin;
        document.body.append(iframe);
        (window as unknown as { __iframeLoads: number }).__iframeLoads = ((window as unknown as { __iframeLoads?: number }).__iframeLoads ?? 0) + 1;
    },
    sendToWidget: (json) => iframe?.contentWindow?.postMessage(JSON.parse(json), widgetOrigin),
    onCapabilitiesRequested: (asked) => {
        requested.push([...asked]);
        const ok = fixture.denyAll ? [] : asked.filter((c) => !(fixture.deny ?? []).some((d) => c.startsWith(d)));
        queueMicrotask(() => driver.approveCapabilities(ok));
    },
    onReady: () => undefined,
    navigate: () => undefined,
    setAlwaysOnScreen: (v) => v,
    clientId: () => "test.msc4412.host",
    clientTheme: () => "light",
    clientLanguage: () => "en",
};
const options: EmbedOptions = { clientOrigin: location.origin, ownWidgetDirs: [], allowHttp: true };
const widget = parseWidgetStateEvent("m.widget", "fahrplan", { name: "40C3 Fahrplan", url: fixture.widgetUrl, uses_widget_api: true } as never, options);
const driver = new WidgetHostDriver(widget, options, backend.asBackend(), platform);
window.addEventListener("message", (ev) => {
    if (ev.source === iframe?.contentWindow && ev.origin === widgetOrigin) void driver.handleMessageFromWidget(JSON.stringify(ev.data));
});

(window as unknown as { __host: unknown }).__host = {
    requested,
    state: () => backend.state().map(fromEvent),
    timeline: () => backend.timeline().map(fromEvent),
    inject: (e: Json) => fromEvent(backend.inject(toEvent(e))),
    pendingPagination: () => backend.pendingPagination() ?? null,
    resolvePagination: (events: Json[], startReached: boolean) => backend.resolvePagination(events.map(toEvent), startReached),
};
driver.start();
