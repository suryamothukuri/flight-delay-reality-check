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
  ["gap chart with a route", "/?origin=IND&dest=EWR&view=ranking", click("Matched gap")],
  ["route rates", "/?origin=IND&dest=EWR&view=ranking"],
  ["airport rates", "/?origin=SLC&view=ranking", click("At SLC")],
  ["an airline on its route", "/?origin=ORD&dest=AUS&carrier=UA&month=7&day=5&window=afternoon_evening&hour=18"],
  ["an airline that does not fly there", "/?origin=ORD&dest=AUS&carrier=DL"],
  ["an airline alone", "/?carrier=NK"],
  ["low-sample route", "/?origin=AUS&dest=SDF&day=3"],
  ["domino", "/?view=domino&origin=ATL"],
  ["domino recovery day", "/?view=domino&origin=IND", async (page) => page.locator(".chain-picker button").nth(4).click()],
  ["route timing", "/?origin=ORD&dest=AUS&view=timing"],
  ["airport timing", "/?origin=HNL&view=timing"],
  ["route timing by hour", "/?origin=IND&dest=EWR&day=3&view=timing", click("All of IND by hour")],
  ["timing with too few flights", "/?origin=LAX&dest=FCA&view=timing"],
  ["schedule", "/?view=schedule", async (page) => page.locator("button.dumb-row").first().click()],
  ["schedule from a hub", "/?origin=IND&dest=LGA&view=schedule", async (page) => page.locator("button.dumb-row").first().focus()],
  ["schedule by airline", "/?view=schedule", click("Airlines")],
  ["estimator", "/?origin=ORD&dest=AUS&view=risk"],
  ["estimator with switches off", "/?origin=IND&dest=MCO&carrier=WN&window=midday&hour=11&view=risk", async (page) => { for (const name of ["Hour", "Airline"]) await page.getByRole("switch", { name }).click(); }],
  ["estimator with another airline", "/?origin=IND&dest=EWR&carrier=DL&view=risk", async (page) => page.getByRole("combobox", { name: /^Airline/ }).click()],
  ["same airport twice", "/?origin=ORD&dest=ORD&view=risk"],
  ["airline or schedule", "/?view=risk", click("Airline or schedule")],
  ["accuracy", "/?view=risk", click("Accuracy")],
  ["accuracy for the rarer outcome", "/?view=risk", async (page) => { await click("Accuracy")(page); await click("3+ hours late or canceled")(page); }],
  ["uncovered origin", "/?origin=PBI"],
  ["airports in a state", "/?origin=ORD&state=FL&day=5&carrier=UA", click("Show all 12")],
  ["no route to a state", "/?origin=IND&state=PR"],
  ["a state with no start", "/?state=AK"],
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
