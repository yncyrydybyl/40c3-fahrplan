import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig } from "vitest/config";
import type { Plugin } from "vite";
import pkg from "./package.json";

const VERSION = pkg.version;

/*
 * Production CSP. The one other origin it talks to is the congress API, for the
 * live Fahrplan (CORS *, no credentials). Talk pages open in a new tab. Speaker
 * avatars are not loaded: no third-party requests besides the schedule.
 * 'self' in connect-src and 'wasm-unsafe-eval' are for the new widget API's
 * wasm (@matrix-widget-sdk/widget), fetched from the bundle and compiled.
 * `frame-ancestors` cannot be set from <meta>; the serving nginx adds it.
 */
const CSP =
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; font-src 'self'; " +
    "connect-src 'self' https://api.events.ccc.de; object-src 'none'; form-action 'none'; base-uri 'none'; manifest-src 'none'";

const cspMeta = (): Plugin => ({
    name: "csp-meta",
    apply: "build", // the dev server needs ws: for HMR and inline styles
    transformIndexHtml: () => [
        { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head-prepend" },
    ],
});

export default defineConfig({
    // Served from https://marcade.store/apps/<id>/<version>/ — relative URLs only.
    base: "./",
    define: { __APP_VERSION__: JSON.stringify(VERSION) },
    plugins: [svelte(), cspMeta()],
    build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 700 }, // the schedule snapshot is its own lazy chunk
    // Pre-bundling would move the SDK module away from its wasm (new URL(…, import.meta.url)).
    optimizeDeps: { exclude: ["@matrix-widget-sdk/widget"] },
    server: {
        // Element and the Player frame the widget; without this Vite refuses to be embedded.
        headers: { "X-Frame-Options": "ALLOWALL" },
    },
    test: {
        include: ["src/**/*.test.ts"],
    },
});
