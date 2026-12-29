import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";

type Row = Record<string, unknown>;

/** Reads a synced file straight from disk, decoding tables here rather than with the site's code. */
export const file = (name: string) => JSON.parse(readFileSync(new URL(`../dist/data/${name}`, import.meta.url), "utf8"));
export const rows = (table: { columns: string[]; rows: unknown[][] }): Row[] =>
  table.rows.map((row) => Object.fromEntries(table.columns.map((name, i) => [name, row[i]])));
export const sum = (list: Row[], name: string) => list.reduce((total, row) => total + Number(row[name]), 0);
export const pct = (value: number, digits = 1) => `${(value * 100).toFixed(digits)}%`;
export const whole = (value: number) => value.toLocaleString("en-US");

/** Whether an airport is drawn in one of the map's moved boxes. */
export const isMoved = (region: string) => /^US-(AK|HI)$/.test(region) || !region.startsWith("US-");
/** Lines the map should draw from an airport: none to or from a moved box, except from Honolulu and San Juan. */
export function linesFrom(iata: string) {
  const regions = new Map(rows(file("airports.json").airport_labels).map((row) => [row.airport_id, String(row.region)]));
  const { airport_id: id } = file("airports.json").airports.find((row: Row) => row.iata === iata);
  const dests = rows(file(`routes/${iata}.json`).destinations);
  return ["HNL", "SJU"].includes(iata) ? dests.length : isMoved(regions.get(id)!) ? 0 : dests.filter((row) => !isMoved(regions.get(row.dest_id)!)).length;
}

/** "21:23" to "9:23 PM", worked out here rather than with the site's code. */
export const clock12 = (time: string) => {
  const [hour, minute] = time.split(":");
  return `${Number(hour) % 12 || 12}:${minute} ${Number(hour) < 12 ? "AM" : "PM"}`;
};

/** A trip's chance from the exported table alone. Features left out count as the average flight. */
export function modelChance(target: string, choices: Row, distance: number) {
  const risk = file("model_eval.json").risk_breakdown;
  const scale = risk.targets[target];
  const table = rows(risk.contributions);
  let total = scale.intercept + (scale.distance_log_odds * (distance - scale.distance_mean)) / scale.distance_scale;
  for (const [feature, value] of Object.entries(choices)) {
    total += Number(table.find((row) => row.target === target && row.feature === feature && String(row.value) === String(value))!.log_odds);
  }
  return 1 / (1 + Math.exp(-total));
}

/** Collects console errors, page errors, failed requests and requests to other hosts. */
export function watch(page: Page) {
  const problems: string[] = [];
  const paths: string[] = [];
  page.on("console", (message) => message.type() === "error" && problems.push(`console: ${message.text()}`));
  page.on("pageerror", (error) => problems.push(`page: ${error.message}`));
  page.on("requestfailed", (request) => problems.push(`failed: ${request.url()}`));
  page.on("response", (response) => response.status() >= 400 && problems.push(`${response.status()}: ${response.url()}`));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol === "data:" || url.protocol === "blob:") return;
    if (url.host !== "localhost:4173") problems.push(`outside request: ${request.url()}`);
    paths.push(url.pathname.slice(1) || "index.html");
  });
  return { problems, paths };
}

export async function settled(page: Page) {
  await expect(page.locator("#view")).toBeVisible();
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

/** Lowest contrast between white and the pixels really drawn behind each piece of text. `hide` makes the text itself clear. */
export async function contrastBehind(page: Page, texts: string[], hide: string): Promise<[string, number][]> {
  const lines = await page.evaluate((selectors) =>
    selectors.flatMap((selector) => [...document.querySelectorAll(selector)].flatMap((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return [...range.getClientRects()].map(({ x, y, width, height }) => ({ selector, x: x + scrollX, y: y + scrollY, width, height }));
    })), texts);
  await page.addStyleTag({ content: `${hide} { color: transparent !important; text-decoration-color: transparent !important; } .wordmark svg { visibility: hidden; }` });
  const shot = `data:image/png;base64,${(await page.screenshot({ animations: "disabled", fullPage: true })).toString("base64")}`;
  return page.evaluate(async ([url, boxes]) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const linear = (value: number) => (value <= 10 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
    const worst: Record<string, number> = {};
    for (const box of boxes) {
      const width = Math.min(Math.ceil(box.width), image.width - Math.floor(box.x)), height = Math.min(Math.ceil(box.height), image.height - Math.floor(box.y));
      if (width < 1 || height < 1) continue;
      const { data } = context.getImageData(Math.floor(box.x), Math.floor(box.y), width, height);
      for (let i = 0; i < data.length; i += 4) {
        const light = 0.2126 * linear(data[i]!) + 0.7152 * linear(data[i + 1]!) + 0.0722 * linear(data[i + 2]!);
        worst[box.selector] = Math.min(worst[box.selector] ?? 21, 1.05 / (light + 0.05));
      }
    }
    return Object.entries(worst);
  }, [shot, lines] as const);
}

/** Pixels between the line under the search box, the note (if any), the title, what follows it and the card. Below 0 is an overlap. */
export const headerGaps = (page: Page) => page.evaluate(() => {
  const box = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
  const [scope, note, title, facts, card] = [".scope-line", ".hero .search-note", ".hero h1", ".hero h1 + p", ".card"].map(box);
  return {
    aboveNote: note ? note.top - scope!.bottom : null,
    aboveTitle: title!.top - (note ?? scope)!.bottom,
    belowTitle: (facts ?? card)!.top - title!.bottom,
    aboveCard: card!.top - (facts ?? title)!.bottom,
  };
});
