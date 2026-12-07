// Builds the MSC4412 test host (test/e2e/msc4412) into test/e2e/msc4412-dist for the e2e run.
import { defineConfig } from "vite";

export default defineConfig({
    root: "test/e2e/msc4412",
    base: "./",
    build: { outDir: "../msc4412-dist", emptyOutDir: true, target: "es2022" },
    optimizeDeps: { exclude: ["@matrix-widget-sdk/host"] },
    logLevel: "warn",
});
