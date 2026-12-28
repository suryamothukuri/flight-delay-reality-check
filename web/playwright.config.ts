import { defineConfig } from "@playwright/test";

/** Local-only checks. They need real data (`npm run sync-data`) and a finished `npm run build`,
 *  and drive the installed Chrome against the built files in dist/. */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  workers: 3,
  timeout: 45_000,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:4173", channel: "chrome", headless: true },
  webServer: { command: "npm run preview", url: "http://localhost:4173", reuseExistingServer: false },
});
