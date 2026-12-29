import { expect, test } from "@playwright/test";
import { contrastBehind, settled } from "./helpers";

const TEXTS = [".hero h1", ".hero p", ".top > .link", ".wordmark", ".scope-line"];
const HIDE = ".top, .top *, .hero, .hero *";

// Short, long and very long titles, so that text reaches every part of the photo.
const PAGES = ["/", "/?origin=IND&dest=EWR", "/?origin=DFW&dest=XNA", "/?origin=PBI", "/?origin=CVG&dest=AVP", "/?origin=SEA&state=AK", "/?origin=IND&state=HI", "/?origin=IND&state=MP"];

// The two short windows use the compact layout.
for (const [width, height] of [[1920, 900], [1440, 900], [1440, 780], [1280, 720], [1024, 900], [768, 900], [390, 900], [320, 900]] as const) {
  test(`white text over the hero photo keeps 4.5:1 contrast at ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const url of PAGES) {
      await page.goto(url);
      await settled(page);
      const measured = await contrastBehind(page, TEXTS, HIDE);
      expect(measured.length).toBeGreaterThanOrEqual(3);
      for (const [part, contrast] of measured) {
        test.info().annotations.push({ type: "contrast", description: `${width} ${url} ${part} ${contrast.toFixed(2)}` });
        expect.soft(contrast, `${part} on ${url}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
}

// BOS–ISP is one of 20 rarely flown routes with a 100.0% rate, the widest figure there is.
test("the three rates and their counts fit side by side on the narrowest phones", async ({ page }) => {
  for (const width of [1440, 1101, 1024, 768, 601, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const url of ["/", "/?origin=BOS&dest=ISP", "/?origin=IND&dest=EWR&day=3", "/?origin=ORD&dest=AUS&month=7&day=5&window=afternoon_evening&hour=18"]) {
      await page.goto(url);
      await settled(page);
      const { spill, tops, gap } = await page.locator(".glance .readouts").evaluate((list) => {
        const columns = [...list.children].map((column) => column.getBoundingClientRect());
        const inked = [...list.children].map((column) => {
          const range = document.createRange();
          range.selectNodeContents(column.querySelector(".figure")!);
          return range.getBoundingClientRect();
        });
        return {
          spill: Math.max(...[...list.children].map((column, i) => Math.max(column.scrollWidth - column.clientWidth, inked[i]!.right - columns[i]!.right))),
          tops: new Set(columns.map((column) => Math.round(column.top))).size,
          gap: Math.min(...inked.slice(1).map((box, i) => box.left - inked[i]!.right)),
        };
      });
      expect(spill, `wider than its column at ${width}px on ${url}`).toBeLessThanOrEqual(0.5);
      expect(tops, `stacked at ${width}px on ${url}`).toBe(1);
      expect(gap, `figures too close at ${width}px on ${url}`).toBeGreaterThanOrEqual(8);
    }
  }
});

test("long city names wrap inside the page", async ({ page }) => {
  for (const width of [768, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const url of ["/?origin=DFW&dest=XNA", "/?origin=ATL&dest=GSP", "/?origin=CVG", "/?origin=ATL&dest=GTR", "/?origin=PBI"]) {
      await page.goto(url);
      await settled(page);
      const { title, page: overflow } = await page.evaluate(() => {
        const heading = document.querySelector("h1")!;
        return { title: heading.scrollWidth - heading.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
      });
      expect(title, `title cut at ${width}px on ${url}`).toBeLessThanOrEqual(0);
      expect(overflow, `sideways overflow at ${width}px on ${url}`).toBeLessThanOrEqual(0);
    }
  }
});

test("cause colors on the page are the poster ones, and are never used for text", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
  const colors = ["#c92c14", "#4a3fbf", "#2b93d9", "#b97f00", "#7d7899"].map(rgb);
  expect(await page.locator(".causes-key i").evaluateAll((list) => list.map((swatch) => getComputedStyle(swatch).backgroundColor))).toEqual(colors);
  for (const view of ["map", "ranking", "domino", "timing&origin=ORD", "schedule", "risk&origin=ORD&dest=AUS"]) {
    await page.goto(`/?view=${view}`);
    await settled(page);
    const gold = await page.evaluate((color) => [...document.querySelectorAll("body *")].filter((element) => {
      const style = getComputedStyle(element);
      return style.color === color || (element instanceof SVGTextElement && style.fill === color);
    }).length, rgb("#b97f00"));
    expect(gold, `gold text in ${view}`).toBe(0);
  }
});
