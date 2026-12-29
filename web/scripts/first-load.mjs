// Gzipped size of everything the built site downloads on a first visit to "/".
// Playwright checks (e2e/network.spec.ts) that the browser requests exactly this kind of list.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const TARGET_KB = 400;
const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const manifest = JSON.parse(readFileSync(join(dist, ".vite/manifest.json"), "utf8"));

const wanted = new Set(["index.html", "favicon.svg"]);
function follow(key) {
  const chunk = manifest[key];
  if (!chunk || wanted.has(chunk.file)) return;
  wanted.add(chunk.file);
  (chunk.css ?? []).forEach((file) => wanted.add(file));
  (chunk.imports ?? []).forEach(follow);
}
follow("index.html");
follow("src/views/MapView.tsx"); // the default view
// The hero is a srcset. The larger file is what a desktop with a sharp (2x) screen loads; other screens load less.
const HERO = "wing-1900.avif", HERO_SMALL = "wing-950.avif";
for (const [key, chunk] of Object.entries(manifest)) {
  if (/(anybody-latin-wght|b612-latin-(400|700)|b612-mono-latin-(400|700))-normal\.woff2$/.test(key) || key.endsWith(HERO)) wanted.add(chunk.file);
}
["data/site.json", "data/airports.json"].forEach((file) => wanted.add(file));

if (process.argv.includes("--list")) {
  console.log(JSON.stringify([...wanted]));
  process.exit(0);
}

let total = 0;
for (const file of wanted) {
  const path = join(dist, file);
  if (!existsSync(path)) {
    console.log(`${"absent".padStart(9)}  ${file}`);
    continue;
  }
  const body = readFileSync(path);
  // Fonts and photos are already compressed, so hosts send them as they are.
  const size = /\.(woff2|avif)$/.test(file) ? body.length : gzipSync(body, { level: 9 }).length;
  total += size;
  console.log(`${(size / 1000).toFixed(1).padStart(6)} KB  ${file}`);
}
console.log(`${(total / 1000).toFixed(1).padStart(6)} KB  total (target ${TARGET_KB} KB)`);
const small = Object.entries(manifest).find(([key]) => key.endsWith(HERO_SMALL));
if (small) console.log(`           Phones and standard screens load ${HERO_SMALL} (${(readFileSync(join(dist, small[1].file)).length / 1000).toFixed(1)} KB) in place of ${HERO}.`);
if (total > TARGET_KB * 1000) process.exitCode = 1;
