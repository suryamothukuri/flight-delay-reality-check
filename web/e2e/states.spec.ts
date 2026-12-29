import { expect, test, type Page } from "@playwright/test";
import { file, rows, settled, sum, watch, whole } from "./helpers";

const ask = async (page: Page, text: string, from = "/") => {
  await page.goto(from);
  await settled(page);
  await page.getByRole("combobox", { name: "Search a route" }).fill(text);
  await page.keyboard.press("Enter");
};
const title = (page: Page) => page.getByRole("heading", { level: 1 });
const note = (page: Page) => page.locator(".search-note");
const chips = (page: Page) => page.locator(".chips button");
const allButton = (page: Page) => page.getByRole("button", { name: /^Show all \d+$/ });

/** Scheduled flights to a state's airports, read from the route file rather than with the site's code. */
function toState(from: string, state: string) {
  const regions = new Map(rows(file("airports.json").airport_labels).map((row) => [row.airport_id, String(row.region)]));
  const carriers = rows(file(`routes/${from}.json`).carriers);
  return rows(file(`routes/${from}.json`).destinations)
    .filter((row) => regions.get(row.dest_id) === `US-${state}` || regions.get(row.dest_id)!.startsWith(`${state}-`))
    .map((row) => ({ iata: String(row.iata), n: sum(carriers.filter((item) => item.dest_id === row.dest_id), "n") }))
    .sort((a, b) => b.n - a.n);
}
const enough = (from: string, state: string) => toState(from, state).filter((row) => row.n >= 30);
const shown = async (page: Page) =>
  (await chips(page).allInnerTexts()).map((text) => text.replace(/\s+/g, " ").match(/^(\w{3}) .+? ([\d,]+) flights$/)!.slice(1));
const expected = (list: { iata: string; n: number }[]) => list.map(({ iata, n }) => [iata, whole(n)]);

test("Seattle to Alaska asks which airport, busiest first, and Anchorage opens SEA–ANC", async ({ page }) => {
  const { problems } = watch(page);
  await ask(page, "Seattle to Alaska");
  await expect(title(page)).toHaveText("Where in Alaska are you flying to?");
  await expect(page).toHaveTitle("Seattle to Alaska | Flight-Delay Reality Check");
  expect(toState("SEA", "AK").some(({ n }) => n < 30), "a rare route to leave out").toBe(true);
  expect(await shown(page)).toEqual(expected(enough("SEA", "AK")));
  await expect(page.locator(".notice")).toContainText("Scheduled flights, January 2025 to October 2026. Routes under 30 flights are left out.");
  await expect(page).not.toHaveURL(/carrier=/);
  await chips(page).filter({ hasText: "Anchorage" }).click();
  await expect(page).toHaveURL(/\?origin=SEA&dest=ANC$/);
  await expect(title(page)).toHaveText("Seattle to Anchorage");
  await page.goBack();
  await expect(title(page)).toHaveText("Where in Alaska are you flying to?");
  expect(problems).toEqual([]);
});

test("Chicago to Hawaii offers Honolulu, Maui and Kona", async ({ page }) => {
  await ask(page, "Chicago to Hawaii");
  await expect(title(page)).toHaveText("Where in Hawaii are you flying to?");
  await expect(chips(page)).toHaveCount(3);
  expect((await shown(page)).map(([iata]) => iata)).toEqual(["HNL", "OGG", "KOA"]);
  await expect(allButton(page)).toHaveCount(0);
});

test("one airport with enough flights opens at once", async ({ page }) => {
  expect(enough("ORD", "PR").map(({ iata }) => iata)).toEqual(["SJU"]);
  await ask(page, "Chicago to Puerto Rico, Friday");
  await expect(page).toHaveURL(/\?origin=ORD&dest=SJU&day=5$/);
  await expect(title(page)).toHaveText("Chicago to San Juan");
  await ask(page, "Honolulu to American Samoa");
  await expect(page).toHaveURL(/\?origin=HNL&dest=PPG$/); // no carrier: this is not American
  await expect(title(page)).toContainText("to Pago Pago");
});

test("Chicago to Florida shows six, then all, West Palm Beach included", async ({ page }) => {
  const all = enough("ORD", "FL");
  await ask(page, "Chicago to Florida");
  await expect(title(page)).toHaveText("Where in Florida are you flying to?");
  await expect(note(page)).toHaveText("Showing ORD for Chicago, which has the most nonstop flights to Florida. Switch to MDW");
  await expect(chips(page)).toHaveCount(6);
  expect(await shown(page)).toEqual(expected(all.slice(0, 6)));
  await expect(allButton(page)).toHaveText(`Show all ${all.length}`);
  await allButton(page).press("Enter");
  await expect(chips(page)).toHaveCount(all.length);
  await expect(chips(page).nth(6)).toBeFocused();
  expect(await shown(page)).toEqual(expected(all));
  await expect(allButton(page)).toHaveCount(0);
  await chips(page).filter({ hasText: "DJT" }).click();
  await expect(title(page)).toHaveText("Chicago to West Palm Beach");
});

test("the switch to a city's other airport asks again from there", async ({ page }) => {
  await ask(page, "Chicago to Florida on Friday");
  await note(page).getByRole("button", { name: "MDW" }).click();
  await expect(page).toHaveURL(/\?origin=MDW&state=FL&day=5$/);
  await expect(page.locator(".notice")).toContainText("nonstop flights from MDW, Chicago");
  expect(await shown(page)).toEqual(expected(enough("MDW", "FL").slice(0, 6)));
});

test("Indianapolis to Hawaii says there is no nonstop flight, and what to do next", async ({ page }) => {
  expect(toState("IND", "HI")).toEqual([]);
  await ask(page, "Indianapolis to Hawaii");
  await expect(title(page)).toHaveText("No nonstop flights from Indianapolis to Hawaii in this data.");
  await expect(page.getByRole("heading", { name: "Busiest starting airports for Hawaii" })).toBeVisible();
  await page.getByRole("button", { name: "Show all of IND" }).click();
  await expect(title(page)).toHaveText("Departures from Indianapolis");
  // A handful of flights is not enough to show, and the page says so.
  const [few] = toState("IND", "PR");
  await ask(page, "Indianapolis to Puerto Rico");
  await expect(title(page)).toHaveText("No nonstop flights from Indianapolis to Puerto Rico in this data.");
  await expect(page.locator(".notice")).toContainText(`San Juan (SJU) had ${few!.n} flights, too few to show.`);
});

test("cities and airlines read as before", async ({ page }) => {
  await ask(page, "New York to Los Angeles");
  await expect(page).toHaveURL(/\?origin=JFK&dest=LAX$/);
  await expect(note(page)).toHaveText("Showing JFK for New York, the busiest nonstop route. Switch to EWR");
  await ask(page, "Alaska from Seattle to Anchorage");
  await expect(page).toHaveURL(/\?origin=SEA&dest=ANC&carrier=AS%2BHA$/);
  await expect(page.locator(".glance")).toContainText("Alaska");
  await ask(page, "Chicago to Kansas City");
  await expect(page).toHaveURL(/dest=MCI/);
  await ask(page, "Denver to Washington");
  await expect(page).toHaveURL(/\?origin=DEN&dest=IAD$/);
});

test("the day, time and airline stay after an airport is chosen", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 29, 12)); // a Tuesday
  await ask(page, "flying United from Chicago to Florida next Friday morning");
  await expect(page.locator(".notice")).toContainText("Your search keeps United, Friday, 5–9 AM and January.");
  await expect(page.locator(".notice")).toContainText("Scheduled flights on all airlines");
  await chips(page).filter({ hasText: "Orlando" }).click();
  await expect(page).toHaveURL(/\?origin=ORD&dest=MCO&month=1&day=5&window=early_morning&hour=7&carrier=UA$/);
  await expect(note(page)).toContainText("showing all of January");
  await expect(page.locator(".glance")).toContainText("United on ORD–MCO");
});

test("a named airline picks the airport it flies from", async ({ page }) => {
  await ask(page, "Southwest from Chicago to Florida");
  await expect(page).toHaveURL(/\?origin=MDW&state=FL&carrier=WN$/);
  await expect(note(page)).toHaveText("Showing MDW for Chicago, where Southwest flies most. Switch to ORD");
});

test("Virginia and West Virginia are two states", async ({ page }) => {
  await ask(page, "Atlanta to Virginia");
  await expect(title(page)).toHaveText("Where in Virginia are you flying to?");
  expect(await shown(page)).toEqual(expected(enough("ATL", "VA").slice(0, 6)));
  await ask(page, "Atlanta to West Virginia");
  const west = enough("ATL", "WV");
  if (west.length === 1) await expect(page).toHaveURL(new RegExp(`dest=${west[0]!.iata}$`));
  else await expect(title(page)).toHaveText(west.length ? "Where in West Virginia are you flying to?" : "No nonstop flights from Atlanta to West Virginia in this data.");
});

test("a state with no start asks where from", async ({ page }) => {
  await ask(page, "to Alaska");
  await expect(title(page)).toHaveText("Where are you flying to Alaska from?");
  await chips(page).filter({ hasText: "Seattle" }).click();
  await expect(title(page)).toHaveText("Where in Alaska are you flying to?");
  await expect(page).toHaveURL(/\?origin=SEA&state=AK$/);
});

test("a shared link opens the same question, and skips it when one airport is left", async ({ page }) => {
  await page.goto("/?origin=SEA&state=AK&day=5");
  await expect(title(page)).toHaveText("Where in Alaska are you flying to?");
  await expect(page.locator(".notice")).toContainText("Your search keeps Friday.");
  await page.goto("/?origin=ORD&state=PR&day=5");
  await expect(page).toHaveURL(/\?origin=ORD&dest=SJU&day=5$/);
  await page.goto("/?origin=ORD&state=DE");
  await expect(page.locator(".notice")).toContainText("This data has no airport in Delaware.");
});

const LONG = "flying United from Chicago to Florida next Friday morning";
test("the tabs stay on screen at 1440 × 780, with every airport shown too", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 780 });
  for (const text of ["Seattle to Alaska", "Chicago to Florida", LONG, "Indianapolis to Hawaii", "Indianapolis to Puerto Rico", "to Alaska"]) {
    await ask(page, text);
    await expect(page.locator(".notice")).toBeVisible();
    await settled(page);
    const bottom = () => page.locator(".tabs").evaluate((tabs) => tabs.getBoundingClientRect().bottom + scrollY);
    expect(await bottom(), text).toBeLessThanOrEqual(780);
    if (!(await allButton(page).count())) continue;
    await allButton(page).click();
    expect(await bottom(), `${text}, all`).toBeLessThanOrEqual(780);
  }
});

test("everything wraps inside a phone", async ({ page }) => {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const text of ["Seattle to Alaska", LONG, "Indianapolis to Hawaii", "Chicago to the U.S. Virgin Islands", "Indianapolis to American Samoa"]) {
      await ask(page, text);
      await settled(page);
      if (await allButton(page).count()) await allButton(page).click();
      const spill = await page.evaluate(() => {
        const cut = [...document.querySelectorAll("h1, .search-note, .notice, .notice button")].filter((part) => part.scrollWidth > part.clientWidth + 1 || part.getBoundingClientRect().right > innerWidth);
        return { cut: cut.map((part) => part.textContent), page: document.documentElement.scrollWidth - innerWidth };
      });
      expect(spill.cut, `${text} at ${width}px`).toEqual([]);
      expect(spill.page, `${text} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});
