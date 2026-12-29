import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { settled, watch } from "./helpers";

const routeFiles = (paths: string[]) => paths.filter((path) => path.startsWith("data/routes/"));

test("a first visit downloads exactly the files that first-load.mjs adds up", async ({ browser }) => {
  // A sharp desktop screen, which picks the larger hero photo.
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const { paths, problems } = watch(page);
  await page.goto("/");
  await settled(page);
  await page.waitForTimeout(500);
  const counted: string[] = JSON.parse(execFileSync("node", ["scripts/first-load.mjs", "--list"], { encoding: "utf8" }));
  // Headless Chrome does not always ask for the tab icon.
  const seen = [...new Set(paths)].filter((path) => path !== "favicon.svg").sort();
  expect(seen).toEqual(counted.filter((path) => path !== "favicon.svg").sort());
  expect(problems).toEqual([]);
  await page.close();
});

test("other screens load only the small hero photo", async ({ browser }) => {
  for (const [width, deviceScaleFactor] of [[1440, 1], [768, 1], [390, 3]] as const) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, deviceScaleFactor });
    const { paths } = watch(page);
    await page.goto("/");
    await settled(page);
    expect(paths.filter((path) => path.endsWith(".avif")).map((path) => path.replace(/-[^-]+$/, "")), `${width}px at ${deviceScaleFactor}x`).toEqual(["assets/wing-950"]);
    await page.close();
  }
});

test("each origin loads one route file, once", async ({ page }) => {
  const { paths } = watch(page);
  await page.goto("/?origin=ORD&dest=AUS");
  await settled(page);
  expect(routeFiles(paths)).toEqual(["data/routes/ORD.json"]);
  for (const view of ["Fair ranking", "Timing", "Risk model", "Map"]) {
    await page.getByRole("tab", { name: view }).click();
    await settled(page);
  }
  await page.getByRole("button", { name: "All airports" }).or(page.getByRole("button", { name: "All of ORD" })).click();
  await page.getByRole("button", { name: "All airports" }).click();
  await page.getByRole("button", { name: /^SLC/ }).first().click();
  await settled(page);
  await page.goBack();
  await page.goBack();
  await settled(page);
  expect(routeFiles(paths)).toEqual(["data/routes/ORD.json", "data/routes/SLC.json"]);
});

test("site.json is always revalidated and data files carry their hash", async ({ page }) => {
  const urls: { url: string; cache?: string }[] = [];
  page.on("request", async (request) => {
    if (request.url().includes("/data/")) urls.push({ url: request.url(), cache: (await request.allHeaders())["cache-control"] });
  });
  await page.goto("/");
  await settled(page);
  await page.reload();
  await settled(page);
  const site = urls.filter(({ url }) => url.endsWith("data/site.json"));
  expect(site).toHaveLength(2);
  for (const { cache } of site) expect(cache).toMatch(/max-age=0|no-cache/);
  for (const { url } of urls.filter(({ url: u }) => !u.includes("site.json"))) expect(url).toMatch(/\?v=[0-9a-f]{12}$/);
});

test("a failed file says so and can be retried", async ({ page }) => {
  await page.route("**/national_rankings.json*", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto("/?view=ranking");
  await expect(page.getByRole("alert")).toContainText("did not load");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator("button.gap-row")).toHaveCount(9);
});

test("a missing data file is not mistaken for data", async ({ page }) => {
  await page.route("**/data/site.json", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("sync-data");
});

test("the default build has no AI helper: an unreadable question sends nothing", async ({ page }) => {
  const { paths, problems } = watch(page);
  await page.goto("/");
  await page.getByRole("combobox").fill("windy city to Austin");
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.locator(".search-note")).toContainText("Could not use “windy city”");
  await page.getByRole("button", { name: "Receipts and caveats" }).click();
  await expect(page.getByRole("heading", { name: "Limits of the risk model" })).toBeVisible();
  await expect(page.getByText("AI helper")).toHaveCount(0);
  expect(paths.filter((path) => path.startsWith("api/") || path.includes("aiParser"))).toEqual([]);
  expect(problems).toEqual([]);
});
