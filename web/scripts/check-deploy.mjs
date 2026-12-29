// Checks dist/ before an upload to Cloudflare Pages, and stops with a list of anything wrong.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dist = process.argv[2] ? resolve(process.argv[2]) : resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const LIMIT = 25 * 1024 * 1024; // Cloudflare Pages: 25 MiB per file
const MAX_FILES = 20_000; // and 20,000 files on the Free plan
const problems = [];
const read = (name) => readFileSync(join(dist, name), "utf8");
const json = (name) => {
  try {
    return JSON.parse(read(name));
  } catch (error) {
    problems.push(`${name}: ${error.message}`);
    return null;
  }
};

if (!existsSync(dist)) {
  console.error(`check-deploy: no folder ${dist}. Run "npm run build:deploy" first.`);
  process.exit(1);
}
const files = readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(dist, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));

for (const name of ["index.html", "_headers", "_routes.json", "assets/404.html", "data/404.html", "data/site.json"]) {
  if (!files.includes(name)) problems.push(`missing ${name}`);
}
// A 404.html at the top would switch off the fallback to index.html.
if (files.includes("404.html")) problems.push("404.html at the top level turns off the index.html fallback");
for (const name of files) {
  if (/(^|\/)\.env|\.dev\.vars|\.map$|\.duckdb|\.zip$/.test(name)) problems.push(`must not be uploaded: ${name}`);
  if (name.startsWith("functions/")) problems.push(`function source inside dist: ${name}`);
  if (statSync(join(dist, name)).size > LIMIT) problems.push(`over 25 MiB: ${name}`);
}
if (files.length > MAX_FILES) problems.push(`${files.length} files, over the limit of ${MAX_FILES}`);

if (files.includes("_headers")) {
  const headers = read("_headers");
  for (const text of ["Content-Security-Policy:", "/assets/*", "/data/*", "/data/site.json\n  ! Cache-Control"]) {
    if (!headers.includes(text)) problems.push(`_headers: no "${text.split("\n")[0]}" rule`);
  }
}
const routes = files.includes("_routes.json") ? json("_routes.json") : null;
if (routes && JSON.stringify(routes.include) !== '["/api/parse"]') problems.push("_routes.json: only /api/parse may run a Function");

const site = files.includes("data/site.json") ? json("data/site.json") : null;
if (site) {
  const listed = Object.keys(site.files);
  if (listed.length !== 55) problems.push(`site.json lists ${listed.length} exports, not 55`);
  for (const name of listed) {
    if (!files.includes(`data/${name}`)) problems.push(`missing data/${name}`);
    else if (createHash("sha256").update(readFileSync(join(dist, "data", name))).digest("hex").slice(0, 12) !== site.files[name]) {
      problems.push(`data/${name} does not match its hash in site.json. Run "npm run sync-data" and build again.`);
    }
  }
  const extra = files.filter((name) => name.startsWith("data/") && !["data/site.json", "data/404.html"].includes(name) && !listed.includes(name.slice(5)));
  if (extra.length) problems.push(`not listed in site.json: ${extra.join(", ")}`);
}

if (problems.length) {
  console.error(`check-deploy: ${problems.length} problem(s)\n${problems.map((text) => `  - ${text}`).join("\n")}`);
  process.exit(1);
}
const bytes = files.reduce((sum, name) => sum + statSync(join(dist, name)).size, 0);
console.log(`check-deploy: ${files.length} files, ${(bytes / 1e6).toFixed(1)} MB, 55 exports match site.json`);
console.log(`check-deploy: the AI helper is ${files.some((name) => /^assets\/aiParser-.*\.js$/.test(name)) ? "on" : "off (npm run build:deploy turns it on)"}`);
