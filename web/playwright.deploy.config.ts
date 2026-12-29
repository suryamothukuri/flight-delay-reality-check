import { defineConfig } from "@playwright/test";

/** Checks headers, 404s and the question helper in Cloudflare's own local server, with a fake AI and no account.
 *  They need `npm run build:deploy` first. The first run downloads wrangler. */
const PORT = 8788;
export default defineConfig({
  testDir: "e2e-deploy",
  testMatch: "*.spec.ts",
  fullyParallel: true,
  workers: 2,
  timeout: 45_000,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, channel: "chrome", headless: true },
  webServer: {
    command: "node scripts/pages-preview.mjs --fake-ai",
    env: { PORT: String(PORT) },
    url: `http://localhost:${PORT}`,
    timeout: 90_000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5000 },
    reuseExistingServer: false,
  },
});
