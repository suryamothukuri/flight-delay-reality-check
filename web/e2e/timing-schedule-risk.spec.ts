import { expect, test, type Page } from "@playwright/test";
import { file, modelChance, pct, rows, settled, watch, whole } from "./helpers";

type Row = Record<string, unknown>;
const open = async (page: Page, url: string) => {
  await page.goto(url);
  await settled(page);
};
const byRoute = (from: string, to: string, table: "heatmap" | "carriers") => {
  const route = file(`routes/${from}.json`);
  const dest = rows(route.destinations).find((row) => row.iata === to)!;
  return rows(route[table]).filter((row) => row.dest_id === dest.dest_id);
};
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const HOURS: Row = { early_morning: "5–9 AM", midday: "9 AM–3 PM", afternoon_evening: "3–9 PM", late_night: "9 PM–5 AM" };
const RATES = { "15+ min late": "delay_15_rate", "3+ hours late or canceled": "severe_3hr_cancel_rate", Canceled: "cancel_rate" };

test("Lowest and Highest come from slots with 100+ flights, or 30+ and marked as rough, for all three measures", async ({ page }) => {
  for (const [from, to] of [["IND", "EWR"], ["ORD", "AUS"], ["IND", "AUS"], ["LAX", "BZN"]] as const) {
    await open(page, `/?origin=${from}&dest=${to}&view=timing`);
    const cells = byRoute(from, to, "heatmap");
    for (const [label, rate] of Object.entries(RATES)) {
      await page.locator(".segmented").getByText(label, { exact: true }).click();
      // The flights behind each rate: completed, completed plus canceled, or all scheduled.
      const basis = (row: Row) => (rate === "cancel_rate" ? Number(row.n) : Number(row.completed_n) + (rate === "delay_15_rate" ? 0 : Math.round(Number(row.cancel_rate) * Number(row.n))));
      const usable = cells.filter((row) => Number(row.n) >= 30 && row[rate] !== null);
      const plenty = usable.filter((row) => basis(row) >= 100);
      const solid = plenty.length > 1 ? plenty : usable;
      await expect(page.locator(".extremes-side .note"), `${from}–${to} ${label}`).toHaveCount(plenty.length > 1 ? 0 : 1);
      const values = solid.map((row) => Number(row[rate]));
      for (const [kind, value] of [["lowest", Math.min(...values)], ["highest", Math.max(...values)]] as const) {
        const card = page.locator(`[data-extreme=${kind}]`);
        const names = solid.filter((row) => row[rate] === value).map((row) => `${DAYS[Number(row.weekday) - 1]}, ${HOURS[String(row.dep_window)]}`);
        await expect(card.locator(".figure")).toHaveText(pct(value));
        const shown = (await card.locator("dt b").textContent())!.replaceAll("\u00a0", " ");
        expect(names).toContain(shown);
        await expect(card.locator("small")).toContainText(`of ${whole(basis(solid.filter((row) => row[rate] === value)[names.indexOf(shown)]!))} `);
      }
    }
  }
});

test("the Lowest and Highest rates line up when the cards sit side by side", async ({ page }) => {
  await open(page, "/?origin=ORD&dest=AUS&view=timing");
  for (const width of [1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const label of Object.keys(RATES)) {
      await page.locator(".segmented").getByText(label, { exact: true }).click();
      const tops = await page.locator(".extreme .figure").evaluateAll((figures) => figures.map((figure) => figure.getBoundingClientRect().top));
      expect(Math.abs(tops[0]! - tops[1]!), `${label} at ${width}px`).toBeLessThan(1);
    }
  }
});

test("the empty Risk inputs show their whole text on phones", async ({ page }) => {
  await open(page, "/?view=risk");
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const cut = await page.locator(".fields .picker > button > span").evaluateAll((texts) => texts.filter((text) => text.scrollWidth > text.clientWidth).map((text) => text.textContent));
    expect(cut, `${width}px`).toEqual([]);
  }
});

test("windows without flights are dropped and named, and the hourly switch belongs to one route", async ({ page }) => {
  await open(page, "/?origin=IND&dest=EWR&day=3&view=timing");
  const note = page.locator("[data-timing-note]");
  await expect(note).toContainText("No flights on IND–EWR leave 9 PM–5 AM.");
  await page.getByText("All of IND by hour", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Best and worst times to leave IND" })).toBeVisible();
  await expect(note).toContainText("No flights leave IND 11 PM–5 AM.");
  await page.getByText("IND–EWR", { exact: true }).last().click();
  await expect(page.getByRole("heading", { name: "Best and worst times, IND–EWR" })).toBeVisible();
  await page.getByText("All of IND by hour", { exact: true }).click();
  await page.getByRole("combobox", { name: "Search a route" }).fill("ORD to AUS");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Best and worst times, ORD–AUS" })).toBeVisible();
  await expect(note).not.toContainText("No flights"); // this route has red-eyes
});

test("each measure shows its own numeric ranges", async ({ page }) => {
  await open(page, "/?origin=ORD&dest=AUS&view=timing");
  const legend = page.locator(".heat .legend li");
  await expect(legend).toHaveText(["under 12%", "12–16%", "16–20%", "20–24%", "24–28%", "28–32%", "32–40%", "40–50%", "50% or more", "under 100 flights"]);
  for (const label of ["3+ hours late or canceled", "Canceled"]) {
    await page.locator(".segmented").getByText(label, { exact: true }).click();
    await expect(legend).toHaveText(["under 1%", "1–2%", "2–3%", "3–4%", "4–6%", "6–8%", "8–12%", "12–16%", "16% or more", "under 100 flights"]);
  }
});

test("a route with only small slots names no best time and offers the airport's hours", async ({ page }) => {
  expect(byRoute("LAX", "FCA", "heatmap").every((row) => row.low_sample)).toBe(true);
  await open(page, "/?origin=LAX&dest=FCA&view=timing");
  await expect(page.locator("[data-extreme]")).toHaveCount(0);
  await expect(page.locator(".extremes")).toContainText("All 18 day and time slots have fewer than 30 flights");
  await expect(page.locator(".heat .legend")).toContainText("fewer than 30 flights");
  await page.getByRole("button", { name: "See all of LAX by hour" }).click();
  await expect(page.locator("[data-extreme]")).toHaveCount(2);
});

test("schedule markers stay inside their lines at every width, and 2025 shows around 2026", async ({ page }) => {
  for (const width of [1440, 1024, 768, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [url, mode] of [["/?view=schedule", "Routes"], ["/?view=schedule", "Airlines"], ["/?origin=IND&dest=LGA&view=schedule", "Routes"]] as const) {
      await open(page, url);
      await page.getByText(mode, { exact: true }).click();
      const clipped = await page.locator(".dumb-track").evaluateAll((tracks) => tracks.flatMap((track) => {
        const box = track.getBoundingClientRect();
        return [...track.querySelectorAll(".was, .now")].map((mark) => mark.getBoundingClientRect()).filter((mark) => mark.left < box.left || mark.right > box.right);
      }).length);
      expect(clipped, `${mode} at ${width}px`).toBe(0);
    }
    // IND–LGA moved by 0.1 minutes: the dot sits inside the ring with the row's color showing between them.
    const lane = page.locator("button.dumb-row[aria-current] .lane.actual");
    const [ring, dot] = [(await lane.locator(".was").boundingBox())!, (await lane.locator(".now").boundingBox())!];
    expect(dot.x - ring.x - 2.5, `left at ${width}px`).toBeGreaterThan(0.5);
    expect(ring.x + ring.width - 2.5 - dot.x - dot.width, `right at ${width}px`).toBeGreaterThan(0.5);
  }
});

test("hover, focus and tap show 2025 actual → 2026 actual", async ({ page }) => {
  await open(page, "/?view=schedule");
  await expect(page.locator(".dumb-axis b")).toHaveText("Minutes vs. 2025 schedule");
  const row = page.locator("button.dumb-row");
  const tip = page.locator(".dumb-tip");
  await expect(row.first()).toContainText("HPN–ORD");
  await expect(row.first()).toContainText("+10.8");
  await row.first().hover();
  await expect(tip).toContainText("154.1 → 157.0 min (+2.9)");
  await expect(tip).toContainText("155.3 → 166.0 min (+10.8)");
  await row.nth(1).hover({ position: { x: 60, y: 20 } });
  await expect(tip).toHaveCount(1);
  await expect(tip).toContainText("OKC–ORD");
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);
  await row.first().focus();
  await expect(tip).toContainText("HPN–ORD");
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await row.nth(1).click(); // stays open, and its link can be reached
  await page.mouse.move(0, 0);
  await tip.getByRole("button", { name: "Open this route" }).click();
  await expect(page).toHaveURL(/origin=OKC&dest=ORD|dest=ORD&origin=OKC/);
});

test("a row's detail works with the keyboard alone", async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "/?view=schedule");
    const row = page.locator("button.dumb-row").first();
    const tip = page.locator(".dumb-tip");
    const link = tip.getByRole("button", { name: "Open this route" });
    // Focus must be drawn as an outline that stands out from what is behind it.
    const ring = () => page.evaluate(() => {
      const style = getComputedStyle(document.activeElement!);
      return { visible: document.activeElement!.matches(":focus-visible"), line: style.outlineStyle, width: parseFloat(style.outlineWidth), color: style.outlineColor };
    });
    // Reach the first row with Tab, from the control before it.
    await page.getByRole("group", { name: "Comparison" }).getByRole("radio", { checked: true }).focus();
    await page.keyboard.press("Tab");
    await expect(row).toBeFocused();
    expect(await ring()).toEqual({ visible: true, line: "solid", width: 3, color: "rgb(255, 255, 255)" });
    for (const key of ["Enter", "Space"]) {
      await page.keyboard.press("Escape");
      await expect(tip).toHaveCount(0);
      await expect(row).toHaveAttribute("aria-expanded", "false");
      await page.keyboard.press(key);
      await expect(row).toHaveAttribute("aria-expanded", "true");
      await expect(tip).toContainText("HPN–ORD");
      await page.keyboard.press("Tab");
      await expect(link).toBeFocused();
      expect(await ring()).toEqual({ visible: true, line: "solid", width: 3, color: "rgb(26, 20, 70)" });
      await page.keyboard.press("Escape");
      await expect(tip).toHaveCount(0);
      await expect(row).toBeFocused();
    }
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/origin=HPN&dest=ORD|dest=ORD&origin=HPN/);
  }
});

test("the detail explains a change that differs from its rounded averages", async ({ page }) => {
  await open(page, "/?origin=IND&dest=LGA&view=schedule");
  await expect(page.locator("#view")).toContainText("Changes come from the unrounded averages, so one can be 0.1 off");
  const tip = page.locator(".dumb-tip");
  await page.locator("button.dumb-row").first().focus();
  await expect(tip).toContainText("122.4 → 122.2 min (−0.1)");
  await expect(tip).toContainText("worked out before rounding");
});

test.describe("touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("a tap opens and closes the year-to-year line", async ({ page }) => {
    await open(page, "/?origin=IND&dest=LGA&view=schedule");
    await page.locator("button.dumb-row").first().tap();
    await expect(page.locator(".dumb-tip")).toContainText("122.4 → 122.2 min (−0.1)");
    await page.locator("button.dumb-row").first().tap();
    await expect(page.locator(".dumb-tip")).toHaveCount(0);
  });
});

test("switches recalculate both chances and every badge", async ({ page }) => {
  const route = file("routes/IND.json");
  const dest = rows(route.destinations).find((row) => row.iata === "MCO")!;
  const TRIP: Row = { departure_hour: 18, month: 7, carrier: "WN", day_of_week: 5, origin_airport_id: route.airport_id, dest_airport_id: dest.dest_id };
  // Worked out here from the exported table, not with the site's code.
  const expected = (target: string, off: string[]) => modelChance(target, Object.fromEntries(Object.entries(TRIP).filter(([feature]) => !off.includes(feature))), Number(dest.distance));
  const shown = () => page.locator("[data-estimate] data").evaluateAll((list) => list.map((item) => item.getAttribute("value")));
  const names = { departure_hour: "Hour", month: "Month", carrier: "Airline", day_of_week: "Weekday" };
  await open(page, "/?origin=IND&dest=MCO&month=7&day=5&window=afternoon_evening&hour=18&carrier=WN&view=risk");
  const check = async (off: string[]) => {
    await expect.poll(shown).toEqual([expected("is_delay_15", off).toFixed(5), expected("is_severe_3hr_or_cancel", off).toFixed(5)]);
    for (const feature of Object.keys(names)) {
      const others = off.filter((name) => name !== feature);
      const points = Math.round((expected("is_delay_15", others) - expected("is_delay_15", [...others, feature])) * 100);
      await expect(page.locator(`[data-factor=${feature}] p`)).toContainText(`about ${points} point${points === 1 ? "" : "s"} higher`);
    }
  };
  const off: string[] = [];
  await check(off);
  await expect(page.locator("[data-trip=model]")).toContainText(`roughly ${pct(expected("is_delay_15", []), 0)}, for Southwest at 6 PM`);
  const navy = await page.getByRole("switch", { name: "Hour" }).evaluate((button) => getComputedStyle(button).backgroundColor);
  expect(navy).toBe("rgb(26, 20, 70)");
  for (const [feature, name] of Object.entries(names)) {
    await page.getByRole("switch", { name }).click();
    await expect(page.getByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
    off.push(feature);
    await check(off);
  }
  await expect(page.locator(".averaged")).toContainText(`Switched off: hour, month, airline and weekday. With every choice on, it is roughly ${pct(expected("is_delay_15", []), 0)}.`);
  await expect(page.locator(".factors")).toContainText("Points do not add up.");
  await page.getByRole("button", { name: "Switch all on" }).click();
  await check([]);
  // The keyboard works too, and a new pick in a field switches its factor back on.
  await page.getByRole("switch", { name: "Month" }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("switch", { name: "Month" })).toHaveAttribute("aria-checked", "false");
  await page.getByRole("combobox", { name: /^Month/ }).click();
  await page.getByRole("option", { name: "March" }).click();
  await expect(page.getByRole("switch", { name: "Month" })).toHaveAttribute("aria-checked", "true");
});

test("the airline list matches the route, and Spirit is marked as ended", async ({ page }) => {
  for (const [from, to] of [["IND", "EWR"], ["ORD", "AUS"], ["HNL", "OGG"]] as const) {
    await open(page, `/?origin=${from}&dest=${to}&view=risk`);
    await page.getByRole("combobox", { name: /^Airline/ }).click();
    const listed = await page.getByRole("listbox", { name: /^Airline/ }).locator("[role=option] b").allTextContents();
    const flown = byRoute(from, to, "carriers").sort((a, b) => Number(b.n) - Number(a.n)).map((row) => row.carrier);
    expect(listed).toEqual(flown);
    if (from === "IND") await expect(page.getByRole("option", { name: /Spirit/ })).toContainText("ended May 1, 2026");
  }
});

test("an airline that does not fly the route counts as average, in the top card too", async ({ page }) => {
  const trip = "/?origin=IND&dest=EWR&month=7&day=5&window=afternoon_evening&hour=18&view=risk";
  await open(page, trip);
  const average = await page.locator("[data-estimate] data").first().getAttribute("value");
  await open(page, `${trip}&carrier=DL`);
  await expect(page.locator(".fallback")).toHaveText("Delta does not fly IND–EWR in this data, so this estimate uses an average airline.");
  await expect(page.locator("[data-estimate] data").first()).toHaveAttribute("value", average!);
  await expect(page.getByRole("switch", { name: "Airline" })).toBeDisabled();
  await expect(page.locator("[data-trip=model]")).toContainText(`roughly ${pct(Number(average), 0)}, for an average airline`);
  await open(page, `${trip}&carrier=NK`);
  await expect(page.locator(".fallback")).toHaveCount(0);
  await expect(page.locator(".estimate")).toContainText("Spirit's flights ended May 1, 2026");
});

test("From = To is never offered, and a typed link says what to do", async ({ page }) => {
  const { problems } = watch(page);
  await open(page, "/?origin=ORD&dest=ORD&view=risk");
  await expect(page.locator(".glance")).toContainText("Both ends of this trip are ORD. Choose a different destination.");
  await expect(page.locator("#view")).toContainText("From and To are both ORD.");
  await expect(page.locator(".estimate")).toHaveCount(0);
  await page.getByRole("combobox", { name: /^To/ }).click();
  const codes = await page.getByRole("listbox", { name: /^To/ }).locator("[role=option] b").allTextContents();
  expect(codes.length).toBeGreaterThan(100);
  expect(codes).not.toContain("ORD");
  expect(problems).toEqual([]);
});

test("the three redesigned views never widen the page on small phones", async ({ page }) => {
  const views: [string, ((page: Page) => Promise<unknown>)?][] = [
    ["/?origin=ORD&dest=AUS&day=3&view=timing"],
    ["/?origin=ORD&day=3&view=timing"],
    ["/?origin=LAX&dest=FCA&view=timing"],
    ["/?view=schedule", (p) => p.locator("button.dumb-row").nth(2).click()],
    ["/?view=schedule", (p) => p.getByText("Airlines", { exact: true }).click()],
    ["/?origin=SEA&dest=HNL&carrier=AS%2BHA&view=risk", (p) => p.getByRole("switch", { name: "Airline" }).click()],
    ["/?origin=ORD&dest=XNA&view=risk", (p) => p.getByRole("combobox", { name: /^Airline/ }).click()],
    ["/?view=risk", (p) => p.getByText("Airline or schedule", { exact: true }).click()],
    ["/?view=risk", (p) => p.getByText("Accuracy", { exact: true }).click()],
  ];
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [url, act] of views) {
      await open(page, url);
      await act?.(page);
      const spill = await page.evaluate(() => {
        const cut = [...document.querySelectorAll("#view h2, #view b, #view p, #view li")].filter((item) => item.getClientRects().length && !item.closest(".sr-only, .table-scroll, [role=listbox]") && item.getBoundingClientRect().right > innerWidth + 0.5);
        return { page: document.documentElement.scrollWidth - innerWidth, cut: cut.map((item) => item.textContent) };
      });
      expect(spill, `${url} at ${width}px`).toEqual({ page: 0, cut: [] });
    }
  }
});
