/* URL parameters and the initial theme: shared by both protocols, free of any widget SDK. */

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
    return { get: (name) => fragment.get(name) ?? query.get(name) };
}

/** Initial theme: the URL hint first, then the system preference. */
export function initialTheme(params: Params): "light" | "dark" {
    const hint = params.get("theme");
    if (hint?.startsWith("dark")) return "dark";
    if (hint?.startsWith("light")) return "light";
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
