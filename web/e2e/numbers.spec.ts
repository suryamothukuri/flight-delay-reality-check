import { expect, test, type Page } from "@playwright/test";
import { file, pct, rows, settled, sum, whole } from "./helpers";

const readout = (page: Page, name: string) => page.locator(`.glance [data-readout=${name}]`);

async function checkReadouts(page: Page, c: Record<string, number>) {
  const severe = c.severe_3hr_cancel_n! - c.cancelled_n!;
  await expect(readout(page, "late").locator(".figure")).toHaveText(pct(c.delayed_15_n! / c.completed_n!));
  await expect(readout(page, "late")).toContainText(whole(c.delayed_15_n!));
  await expect(readout(page, "severe").locator(".figure")).toHaveText(pct(severe / c.completed_n!));
  await expect(readout(page, "severe")).toContainText(`${whole(severe)} of completed flights`);
  await expect(readout(page, "canceled").locator(".figure")).toHaveText(pct(c.cancelled_n! / c.n!));
  await expect(readout(page, "canceled")).toContainText(`plus ${whole(c.diverted_n!)} diverted`);
}
const FIELDS = ["n", "completed_n", "delayed_15_n", "severe_3hr_cancel_n", "cancelled_n", "diverted_n"];
const totals = (list: Record<string, unknown>[]) => Object.fromEntries(FIELDS.map((name) => [name, sum(list, name)]));

test("national readouts match national_rankings.json", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  const national = file("national_rankings.json");
  await checkReadouts(page, national.totals);
  await expect(page.locator(".hero")).toContainText("14,281,621");
  const overall = rows(national.marketing.overall);
  const minutes = sum(overall, "cause_minutes");
  const shares = await page.locator(".causes-key b").allTextContents();
  const expected = ["carrier", "late_aircraft", "nas", "weather", "security"].map((cause) =>
    pct(overall.reduce((total, row) => total + Number(row[`${cause}_share`]) * Number(row.cause_minutes), 0) / minutes));
  expect(shares).toEqual(expected);
});

for (const iata of ["ORD", "SLC", "HNL", "SJU", "OAK"]) {
  test(`${iata} readouts match every flight in its file and airports.json`, async ({ page }) => {
    const route = file(`routes/${iata}.json`);
    const carriers = rows(route.carriers);
    const c = totals(carriers);
    const hub = file("airports.json").airports.find((item: { iata: string }) => item.iata === iata);
    // Low-sample destinations are in the sum, so it equals the full airport record.
    expect(carriers.some((row) => row.low_sample)).toBe(true);
    expect([c.n, c.completed_n, c.cancelled_n, c.diverted_n]).toEqual([hub.departures_n, hub.completed_n, hub.cancelled_n, hub.diverted_n]);
    expect(c.delayed_15_n! / c.completed_n!).toBeCloseTo(hub.delay_15_rate, 4);
    await page.goto(`/?origin=${iata}`);
    await settled(page);
    await checkReadouts(page, c as Record<string, number>);
    // SJU and HNL routes go through the map insets: every destination must still be drawn.
    await expect(page.locator(".arc")).toHaveCount(route.destinations.rows.length);
  });
}

for (const [from, to] of [["ORD", "AUS"], ["SJU", "MCO"], ["HNL", "OGG"], ["DFW", "DJT"]] as const) {
  test(`${from}–${to} readouts, timing and airlines match its file`, async ({ page }) => {
    const route = file(`routes/${from}.json`);
    const dest = rows(route.destinations).find((row) => row.iata === to)!;
    const here = (table: Parameters<typeof rows>[0]) => rows(table).filter((row) => row.dest_id === dest.dest_id);
    const carriers = here(route.carriers);
    await page.goto(`/?origin=${from}&dest=${to}&view=timing`);
    await settled(page);
    await checkReadouts(page, totals(carriers) as Record<string, number>);
    await page.getByText("Show the numbers as a table").click();
    const shown = await page.locator(".data-table tbody tr").evaluateAll((list) => list.map((row) => [...row.children].slice(1).map((cell) => cell.textContent)));
    expect(shown).toEqual(here(route.heatmap).map((row) => [
      whole(Number(row.n)),
      ...["delay_15_rate", "severe_3hr_cancel_rate", "cancel_rate"].map((name) => (row[name] === null ? "n/a" : pct(Number(row[name])))),
    ]));
    await page.getByRole("tab", { name: "Fair ranking" }).click();
    await page.getByText(`On ${from}–${to}`, { exact: true }).click();
    await page.getByText("Show the numbers as a table").click();
    const airlines = await page.locator(".data-table tbody tr").evaluateAll((list) => list.map((row) => [...row.children].slice(1, 3).map((cell) => cell.textContent)));
    const byN = [...carriers].sort((a, b) => Number(b.n) - Number(a.n));
    expect(airlines).toEqual(byN.map((row) => [whole(Number(row.n)), Number(row.completed_n) ? pct(Number(row.delayed_15_n) / Number(row.completed_n)) : "n/a"]));
  });
}

test("the trip line shows July and Friday evenings separately, and the model's own estimate", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  await page.getByRole("combobox", { name: "Search a route" }).fill("Chicago to Austin, Friday evening in July");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/origin=ORD&dest=AUS&month=7&day=5&window=afternoon_evening&hour=18$/);
  const route = file("routes/ORD.json");
  const dest = rows(route.destinations).find((row) => row.iata === "AUS")!.dest_id;
  const rate = (list: Record<string, unknown>[]) => pct(sum(list, "delayed_15_n") / sum(list, "completed_n"));
  const july = rows(route.months).filter((row) => row.dest_id === dest && String(row.year_month).endsWith("-07"));
  const friday = rows(route.heatmap).filter((row) => row.dest_id === dest && row.weekday === 5 && row.dep_window === "afternoon_evening");
  await expect(page.locator(".trip li").nth(0)).toContainText(`July ${rate(july)}`);
  await expect(page.locator(".trip li").nth(1)).toContainText(`Fridays, 3–9 PM ${rate(friday)}`);
  // 44.8% is the fixture's independently computed 0.44814 for United.
  await expect(page.locator("[data-trip=model]")).toContainText("Model estimate 44.8%");
  await expect(page.locator("[data-trip=model]")).toContainText("Friday at 6 PM, standing in for 3–9 PM");
  await expect(page.getByText("Showing ORD for Chicago.")).toBeVisible();
});

test("the estimator matches the fixture and always shows the 2025 caveat", async ({ page }) => {
  await page.goto("/?origin=ATL&dest=LGA&view=risk&month=6&day=4&hour=17&carrier=WN");
  await settled(page);
  await expect(page.locator("[data-estimate] .figure")).toHaveText([pct(0.53844), pct(0.05577)]);
  await expect(page.locator("[data-factor=carrier]")).toContainText("2025 baseline pattern");
  const hint = page.locator(".shift");
  await expect(hint).toContainText("AS+HA Alaska + Hawaiian+6.5−0.4");
  await expect(hint).toContainText("WN Southwest+2.0+7.1");
  await expect(hint.locator("tr.strong")).toContainText("WN");
});

test("the gap chart shows matched gaps, and head-to-head shows real rates", async ({ page }) => {
  const national = file("national_rankings.json");
  await page.goto("/?view=ranking");
  await settled(page);
  const signed = (value: number) => `${value > 0 ? "+" : "−"}${Math.abs(value * 100).toFixed(1)}`;
  for (const [label, column] of [["All 22 months", "matched_gap"], ["Jan–Oct 2025", "matched_gap_jan_oct_2025"], ["Jan–Oct 2026", "matched_gap_jan_oct_2026"]] as const) {
    await page.getByText(label, { exact: true }).click();
    for (const row of rows(national.marketing.matched)) {
      await expect(page.locator("button.gap-row", { hasText: String(row.carrier) })).toContainText(signed(Number(row[column])));
    }
  }
  await page.getByText("All 22 months", { exact: true }).click();
  await page.getByText("Without inter-island Hawaii").click();
  await expect(page.locator("button.gap-row", { hasText: "AS+HA" })).toContainText("+3.0");
  await page.getByText("Two airlines", { exact: true }).click();
  const pair = rows(national.head_to_head_windows).find((row) => row.window === "All months" && row.carrier_a === "DL" && row.carrier_b === "UA")!;
  const chart = page.locator(".slope svg");
  for (const value of [0.1923, 0.2167, Number(pair.rate_a), Number(pair.rate_b)]) await expect(chart).toContainText(pct(value));
  await expect(page.locator(".finding")).toContainText("A Simpson's paradox");
  await expect(page.locator(".finding")).toContainText("118 of 162 shared routes");
});

test("the airline panel splits its own flights from regional ones", async ({ page }) => {
  const national = file("national_rankings.json");
  const flights = (view: string, carrier: string) => Number(rows(national[view].overall).find((row) => row.carrier === carrier)!.n);
  await page.goto("/?view=ranking");
  await settled(page);
  await page.locator("button.gap-row", { hasText: "UA" }).click();
  await expect(page.getByRole("dialog")).toContainText(`United flies ${pct(flights("operating", "UA") / flights("marketing", "UA"))} of these itself`);
  await page.keyboard.press("Escape");
  await page.locator("button.gap-row", { hasText: "WN" }).click();
  expect(flights("operating", "WN")).toBe(flights("marketing", "WN"));
  await expect(page.getByRole("dialog")).toContainText("Southwest flies all of these itself");
});

test("hub head-to-head rates come from the hub's own flights in every window", async ({ page }) => {
  const national = file("national_rankings.json");
  for (const iata of ["SLC", "MSP", "SEA", "LGA"]) {
    await page.goto(`/?origin=${iata}&view=ranking`);
    await settled(page);
    await page.getByText("Two airlines", { exact: true }).click();
    const route = file(`routes/${iata}.json`);
    for (const [label, window] of [["All 22 months", "All months"], ["Jan–Oct 2025", "2025 (Jan-Oct)"], ["Jan–Oct 2026", "2026 (Jan-Oct)"]] as const) {
      await page.getByText(label, { exact: true }).click();
      const pair = rows(national.airport_head_to_head).find((row) => row.iata === iata && row.window === window && row.carrier_a === "DL" && row.carrier_b === "UA")!;
      const left = ["DL", "UA"].map((carrier) => {
        const list = rows(route.months).filter((row) => row.carrier === carrier && (window === "All months" || (String(row.year_month).startsWith(window.slice(0, 4)) && String(row.year_month).slice(5) <= "10")));
        return sum(list, "delayed_15_n") / sum(list, "completed_n");
      });
      expect(left[0]! - left[1]!, `${iata} ${window}`).toBeCloseTo(Number(pair.overall_gap), 3);
      for (const value of [...left, Number(pair.rate_a), Number(pair.rate_b)]) await expect(page.locator(".slope svg")).toContainText(pct(value));
    }
  }
});
