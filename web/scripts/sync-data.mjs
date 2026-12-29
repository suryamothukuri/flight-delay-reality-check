// Copies the 55 exported JSON files into public/data/ and writes site.json beside them.
// site.json is generated here (it is not an export): file hashes, national totals and cause shares.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(web, "../data/exports");
const target = join(web, "public/data");
const staging = join(web, "public/.data-staging");
const TOP_LEVEL = ["airports", "domino_chains", "model_eval", "national_rankings", "padding_trends"];
const GENERATED = "site.json";
const LIMIT = 25 * 1024 * 1024; // Cloudflare Pages limit per file

function fail(message) {
  console.error(`sync-data: ${message}`);
  process.exit(1);
}

const listJson = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .sort();

if (!existsSync(join(source, "airports.json"))) {
  fail(`no exports in ${source}. Run scripts/build_exports.py and scripts/train_models.py first.`);
}
const airports = JSON.parse(readFileSync(join(source, "airports.json"), "utf8")).airports;
const expected = [
  ...TOP_LEVEL.map((name) => `${name}.json`),
  ...airports.map((airport) => `routes/${airport.iata}.json`),
].sort();
const found = listJson(source).filter((name) => name.endsWith(".json"));
const missing = expected.filter((name) => !found.includes(name));
const extra = found.filter((name) => !expected.includes(name));
if (expected.length !== 55) fail(`expected 55 exports, airports.json implies ${expected.length}`);
if (missing.length || extra.length) fail(`missing: ${missing.join(", ") || "none"}; unexpected: ${extra.join(", ") || "none"}`);

rmSync(staging, { recursive: true, force: true });
mkdirSync(join(staging, "routes"), { recursive: true });
const files = {};
let bytes = 0;
for (const name of expected) {
  const body = readFileSync(join(source, name));
  if (body.length >= LIMIT) fail(`${name} is ${body.length} bytes, over the 25 MiB limit`);
  JSON.parse(body.toString("utf8"));
  files[name] = createHash("sha256").update(body).digest("hex").slice(0, 12);
  bytes += body.length;
  writeFileSync(join(staging, name), body);
}

const national = JSON.parse(readFileSync(join(source, "national_rankings.json"), "utf8"));
const { columns, rows } = national.marketing.overall;
const at = (name) => columns.indexOf(name);
const minutes = rows.reduce((sum, row) => sum + row[at("cause_minutes")], 0);
const causes = Object.fromEntries(
  ["carrier", "late_aircraft", "nas", "weather", "security"].map((cause) => [
    `${cause}_share`,
    Number((rows.reduce((sum, row) => sum + row[at(`${cause}_share`)] * row[at("cause_minutes")], 0) / minutes).toFixed(4)),
  ]),
);
const { n, ...counts } = national.totals;
const site = {
  data_window: national.metadata.data_window,
  totals: { total_flights: n, ...counts },
  causes: { cause_minutes: minutes, ...causes },
  files,
};
writeFileSync(join(staging, GENERATED), JSON.stringify(site));

// Swap the whole folder, so files from an older export cannot linger.
const copied = listJson(staging);
if (copied.length !== 56) fail(`expected 56 files after generating ${GENERATED}, found ${copied.length}`);
// Without 404.html, Cloudflare Pages would answer a missing data file with the home page, cached for a year.
copyFileSync(join(web, "public/assets/404.html"), join(staging, "404.html"));
rmSync(target, { recursive: true, force: true });
renameSync(staging, target);
console.log(`sync-data: 55 exports (${(bytes / 1e6).toFixed(1)} MB) + ${GENERATED} = 56 data files in public/data/`);
