import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { settled, watch } from "./helpers";

const click = (name: string) => (page: Page) => page.getByText(name, { exact: true }).first().click();
const PAGES: [string, string, ((page: Page) => Promise<unknown>)?][] = [
  ["national map", "/"],
  ["hub map with territories", "/?origin=SJU"],
  ["route with trip", "/?origin=ORD&dest=AUS&month=7&day=5&window=afternoon_evening&hour=18"],
  ["gap chart", "/?view=ranking"],
  ["two airlines", "/?origin=SLC&view=ranking", click("Two airlines")],
  ["route slope", "/?origin=ORD&dest=AUS&view=ranking"],
  ["domino", "/?view=domino&origin=ATL"],
  ["route timing", "/?origin=ORD&dest=AUS&view=timing"],
  ["airport timing", "/?origin=HNL&view=timing"],
  ["schedule", "/?view=schedule"],
  ["schedule by airline", "/?view=schedule", click("Airlines")],
  ["estimator", "/?origin=ORD&dest=AUS&view=risk"],
  ["airline or schedule", "/?view=risk", click("Airline or schedule")],
  ["accuracy", "/?view=risk", click("Accuracy")],
  ["uncovered origin", "/?origin=PBI"],
  ["airline drawer", "/?view=ranking", async (page) => page.locator("button.gap-row").first().click()],
  ["route drawer", "/?origin=ORD&dest=AUS", click("Details")],
  ["receipts", "/", click("Receipts and caveats")],
];

for (const width of [1440, 1024, 768, 390]) {
  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, contextOptions: { reducedMotion: "reduce" } });
    for (const [name, url, act] of PAGES) {
      test(name, async ({ page }) => {
        const { problems } = watch(page);
        await page.goto(url);
        await settled(page);
        await act?.(page);
        await settled(page);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, "sideways overflow in px").toBeLessThanOrEqual(0);
        const { violations } = await new AxeBuilder({ page }).analyze();
        expect(violations.map((v) => `${v.id}: ${v.nodes.map((node) => node.target.join(" ")).slice(0, 4).join(" | ")}`)).toEqual([]);
        expect(problems).toEqual([]);
      });
    }
  });
}
