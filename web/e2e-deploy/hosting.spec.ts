import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const site = JSON.parse(readFileSync(new URL("../dist/data/site.json", import.meta.url), "utf8"));
const YEAR = "public, max-age=31536000, immutable";
const RECHECK = "public, max-age=0, must-revalidate";

test("unknown paths get the site, but missing files are real 404s that are not cached", async ({ request }) => {
  for (const path of ["/", "/unknown-path", "/a/b?origin=ORD"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(await response.text(), path).toContain('<div id="root">');
    expect(response.headers()["cache-control"], path).toBe(RECHECK);
  }
  for (const path of ["/assets/missing.js", "/data/missing.json", "/data/routes/NOPE.json?v=0123456789ab", "/data/routes/"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
    expect(await response.text(), path).not.toContain('<div id="root">');
    expect(response.headers()["cache-control"] ?? "", path).not.toMatch(/immutable|max-age=[1-9]/);
  }
});

test("hashed files are kept for a year, and the list of hashes is always rechecked", async ({ request }) => {
  const script = /assets\/[^"]+\.js/.exec(await (await request.get("/")).text())![0];
  for (const path of [`/${script}`, ...["airports.json", "routes/ORD.json"].map((name) => `/data/${name}?v=${site.files[name]}`)]) {
    expect((await request.get(path)).headers()["cache-control"], path).toBe(YEAR);
  }
  expect((await request.get("/data/site.json")).headers()["cache-control"]).toBe(RECHECK);
});

test("every page carries the security headers", async ({ request }) => {
  for (const path of ["/", "/unknown-path", "/data/site.json"]) {
    const headers = (await request.get(path)).headers();
    expect(headers["content-security-policy"], path).toContain("default-src 'none'; script-src 'self'");
    expect(headers, path).toMatchObject({ "x-frame-options": "DENY", "x-content-type-options": "nosniff", "cross-origin-opener-policy": "same-origin" });
  }
});

for (const view of ["map", "ranking", "domino", "timing", "schedule", "risk"]) {
  test(`${view} works under the content security policy`, async ({ page }) => {
    const problems: string[] = [];
    await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (event) => console.error(`CSP ${event.violatedDirective} ${event.blockedURI}`)));
    page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
    page.on("pageerror", (error) => problems.push(error.message));
    await page.goto(`/?origin=ORD&dest=AUS&day=5&view=${view}`);
    await expect(page.getByText(/^Loading/)).toHaveCount(0);
    // Tooltips set inline styles, so open any this view has.
    const charts = page.locator("#view canvas");
    for (let i = 0; i < (await charts.count()); i++) {
      const chart = charts.nth(i);
      await chart.scrollIntoViewIfNeeded();
      const box = (await chart.boundingBox())!;
      for (const across of [0.3, 0.5, 0.7]) await page.mouse.move(box.x + box.width * across, box.y + box.height * 0.5, { steps: 4 });
      await page.waitForTimeout(200);
    }
    await page.getByRole("button", { name: "Receipts and caveats" }).click();
    await expect(page.getByRole("heading", { name: "The AI helper" })).toBeVisible();
    expect(problems).toEqual([]);
  });
}
