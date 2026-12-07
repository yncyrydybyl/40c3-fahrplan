import { defineConfig } from "@playwright/test";

export default defineConfig({
    testDir: "./test/e2e",
    testMatch: "**/*.spec.ts",
    timeout: 30_000,
    use: { baseURL: "http://localhost:4196" },
    webServer: {
        command: "PORT=4196 PORT2=4198 node test/e2e/server.mjs",
        url: "http://localhost:4196/index.html",
        reuseExistingServer: true,
        timeout: 20_000,
    },
});
