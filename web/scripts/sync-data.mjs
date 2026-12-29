// Copies the 55 exported JSON files into public/data/ and writes two generated files beside them. Neither is an export:
// site.json (file hashes, national totals and cause shares) and route_index.json (flights per airport pair and airline).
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
const ROUTE_INDEX = "route_index.json";
const LIMIT = 25 * 1024 * 1024; // Cloudflare Pages limit per file

function fail(message) {
  console.error(`sync-data: ${message}`);
  process.exit(1);
}

const columnsOf = ({ columns }) => (row, name) => row[columns.indexOf(name)];

/** {"AUS": {"UA": 2678, "AA": 2512}} for one origin, from its carriers table. */
function flightsByDestination({ destinations, carriers }) {
  const [place, flown] = [columnsOf(destinations), columnsOf(carriers)];
  const codes = new Map(destinations.rows.map((row) => [place(row, "dest_id"), place(row, "iata")]));
  const found = {};
  for (const row of carriers.rows) (found[codes.get(flown(row, "dest_id"))] ??= {})[flown(row, "carrier")] = flown(row, "n");
  return found;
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
const routeIndex = {};
const hashOf = (body) => createHash("sha256").update(body).digest("hex").slice(0, 12);
let bytes = 0;
for (const name of expected) {
  const body = readFileSync(join(source, name));
  if (body.length >= LIMIT) fail(`${name} is ${body.length} bytes, over the 25 MiB limit`);
  const data = JSON.parse(body.toString("utf8"));
  if (name.startsWith("routes/")) routeIndex[data.iata] = flightsByDestination(data);
  files[name] = hashOf(body);
  bytes += body.length;
  writeFileSync(join(staging, name), body);
}

// Tells a city's airports apart when one is searched for by name. It gets its own hash, so it is cached like the exports.
const indexBody = JSON.stringify(routeIndex);
files[ROUTE_INDEX] = hashOf(indexBody);
writeFileSync(join(staging, ROUTE_INDEX), indexBody);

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
if (copied.length !== 57) fail(`expected 57 files after generating ${GENERATED} and ${ROUTE_INDEX}, found ${copied.length}`);
// Without 404.html, Cloudflare Pages would answer a missing data file with the home page, cached for a year.
copyFileSync(join(web, "public/assets/404.html"), join(staging, "404.html"));
rmSync(target, { recursive: true, force: true });
renameSync(staging, target);
console.log(`sync-data: 55 exports (${(bytes / 1e6).toFixed(1)} MB) + ${GENERATED} and ${ROUTE_INDEX} = 57 data files in public/data/`);
