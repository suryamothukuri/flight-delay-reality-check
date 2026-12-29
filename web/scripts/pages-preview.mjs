// Serves the built site with Cloudflare's own local server, so _headers, _routes.json and functions/ really apply.
// It runs in a temporary copy without the AI binding, because the real one always calls a Cloudflare account.
// --fake-ai adds a stand-in that gives fixed answers. Used by e2e-deploy/.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = process.env.PORT ?? "8788";
if (!existsSync(join(web, "dist/index.html"))) {
  console.error("pages-preview: dist/ is empty. Build first.");
  process.exit(1);
}
const copy = mkdtempSync(join(tmpdir(), "flight-pages-"));
for (const name of ["dist", "functions", "src", "tsconfig.json"]) {
  if (existsSync(join(web, name))) cpSync(join(web, name), join(copy, name), { recursive: true });
}
writeFileSync(join(copy, "wrangler.toml"), readFileSync(join(web, "wrangler.toml"), "utf8").replace(/^\[ai\]\n(?:.+\n?)*/m, ""));
if (process.argv.includes("--fake-ai")) cpSync(join(web, "e2e-deploy/fakeAi.ts"), join(copy, "functions/api/_middleware.ts"));

const { wrangler } = JSON.parse(readFileSync(join(web, "package.json"), "utf8")).scripts;
const [command, ...rest] = wrangler.split(" ");
const server = spawn(command, [...rest, "pages", "dev", "--port", port, "--ip", "127.0.0.1", "--show-interactive-dev-session=false"], {
  cwd: copy, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
});
const stop = () => server.kill("SIGTERM");
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
server.on("exit", (code) => {
  rmSync(copy, { recursive: true, force: true });
  process.exit(code ?? 0);
});
