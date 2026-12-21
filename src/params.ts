/* URL parameters and the initial theme: shared by both protocols, free of any widget SDK. */

/** Only the host appends these, to the query; whoever writes the widget URL must not pin them. */
const HOST_ONLY = new Set(["widgetId", "matrix_widget_id", "parentUrl"]);

/**
 * Drops every postMessage that does not come from the window that embeds us (and, when known,
 * from its origin). matrix-widget-api checks neither on the widget side, so without this a
 * sibling frame (another widget in the room, a frame inside one) could forge room state,
 * events or capability answers. Registered before any SDK listener, in the capture phase.
 */
export function onlyFromParent(origin: string | null): void {
    window.addEventListener(
        "message",
        (e) => {
            if (e.source !== window.parent || (origin && e.origin !== origin)) e.stopImmediatePropagation();
        },
        true,
    );
}

/** Parameters may arrive in the query (host-appended) or the fragment (ours). */
export interface Params {
    get(name: string): string | null;
}

export function readParams(search = window.location.search, hash = window.location.hash): Params {
    const query = new URLSearchParams(search);
    const q = hash.indexOf("?");
    const fragment = new URLSearchParams(q === -1 ? "" : hash.slice(q));
    // Fragment wins: it is where we put our own config, and it never reaches the
    // server hosting the widget. Reading only one source masks the other and the
    // handshake hangs (no parentUrl ⇒ untargeted postMessage).
    return { get: (name) => (HOST_ONLY.has(name) ? query.get(name) : (fragment.get(name) ?? query.get(name))) };
}

/** Initial theme: the URL hint first, then the system preference. */
export function initialTheme(params: Params): "light" | "dark" {
    const hint = params.get("theme");
    if (hint?.startsWith("dark")) return "dark";
    if (hint?.startsWith("light")) return "light";
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
