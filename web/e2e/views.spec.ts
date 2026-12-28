import { expect, test, type Page } from "@playwright/test";
import { contrastBehind, file, pct, rows, settled, sum, watch, whole } from "./helpers";

const WIDTHS = [1440, 1024, 768, 390];
const css = (page: Page, selector: string, name: string) => page.locator(selector).first().evaluate((element, key) => getComputedStyle(element).getPropertyValue(key), name);
const light = (rgb: string) => {
  const [r, g, b] = rgb.match(/[\d.]+/g)!.map((value) => { const v = Number(value) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);

test("the map draws white land on blue, and the chosen route in its own color inside a white casing", async ({ page }) => {
  await page.goto("/?origin=IND&dest=EWR");
  await settled(page);
  await expect(page.getByRole("heading", { name: "Where delays hit from Indianapolis" })).toBeVisible();
  expect(await css(page, ".land", "fill")).toBe("rgb(255, 255, 255)");
  expect(await css(page, "#view", "background-color")).toBe("rgb(124, 196, 242)");
  const arc = page.locator(".arc.picked");
  await expect(arc).toHaveCount(1);
  const [casing, line] = [arc.locator(".casing"), arc.locator("path").last()];
  await expect(line).toHaveAttribute("stroke", "#ec9a86"); // 16.3% is in the 12–18% step
  expect(await casing.evaluate((path) => getComputedStyle(path).stroke)).toBe("rgb(255, 255, 255)");
  expect(Number(await casing.getAttribute("stroke-width")) - Number(await line.getAttribute("stroke-width"))).toBeCloseTo(8); // 4 px each side
  await expect(page.locator(".casing")).toHaveCount(1);
  // Pale lines, and only those, carry a navy edge.
  const edges = await page.locator(".arc").evaluateAll((arcs) => arcs.map((item) => [item.querySelector(".edge") !== null, item.lastElementChild!.getAttribute("stroke")]));
  for (const [edged, color] of edges) expect(edged, String(color)).toBe(["#f5bfae", "#ec9a86"].includes(String(color)));
  // All five insets are framed: Alaska, Hawaii, Puerto Rico, Guam and American Samoa.
  expect((await page.locator(".inset").getAttribute("d"))!.match(/M/g)).toHaveLength(5);
  // Muted labels stay full strength.
  expect(await css(page, ".code-label.dim", "opacity")).toBe("1");
});

test("the map list shows whole rows only, before and after scrolling", async ({ page }) => {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    for (const url of ["/", "/?origin=IND&dest=EWR", "/?origin=HNL"]) {
      await page.goto(url);
      await settled(page);
      const list = page.locator(".map-list ol");
      for (const by of [0, 95, 400]) {
        await list.evaluate((element, top) => element.scrollBy({ top, behavior: "instant" }), by);
        await page.waitForTimeout(120);
        const cut = await list.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return [...element.children].filter((row) => {
            const { top, bottom } = row.getBoundingClientRect();
            return (top < box.top - 1 && bottom > box.top + 1) || (top < box.bottom - 1 && bottom > box.bottom + 1);
          }).length;
        });
        expect(cut, `cut rows at ${width}px on ${url} after ${by}px`).toBe(0);
      }
    }
  }
});

test("the map list opens at its first row, even when the airport's file loads slowly", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/routes/SLC.json*", async (route) => {
    await new Promise((done) => setTimeout(done, 600));
    await route.continue();
  });
  await page.goto("/?origin=SLC");
  await expect(page.locator(".map-list li").first()).toContainText("Denver");
  await settled(page);
  const list = page.locator(".map-list ol");
  expect(await list.evaluate((element) => element.scrollTop)).toBe(0);
  await list.evaluate((element) => element.scrollBy({ top: 400, behavior: "instant" }));
  await page.getByText("Most often late", { exact: true }).click();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
  // No city among the busiest rows is cut short.
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await settled(page);
    const cut = await page.locator(".map-list li button > span:nth-child(2)").evaluateAll((names) => names.slice(0, 10).filter((name) => name.scrollWidth > name.clientWidth).map((name) => name.textContent));
    expect(cut, `${width}px`).toEqual([]);
  }
});

test("the map card agrees with the headline rate", async ({ page }) => {
  for (const url of ["/?origin=SLC", "/?origin=SJU", "/?origin=ORD", "/?origin=IND&dest=EWR", "/?origin=BOS&dest=ISP"]) {
    await page.goto(url);
    await settled(page);
    const rate = await page.locator(".glance [data-readout=late] .figure").textContent();
    await expect(page.locator(".map-headline .figure"), url).toHaveText(rate!);
  }
});

test("fair ranking opens on the matched gap and always offers the switch", async ({ page }) => {
  await page.goto("/?origin=IND&dest=EWR&view=ranking");
  await settled(page);
  const choice = page.getByRole("group", { name: "Comparison" });
  await expect(choice.getByRole("radio", { name: "Matched gap" })).toBeChecked();
  await expect(page.locator(".gap-row.here")).toHaveCount(2);
  for (const carrier of ["UA", "NK"]) await expect(page.locator(".gap-row.here", { hasText: carrier })).toContainText("Flies IND–EWR");
  await choice.getByText("On IND–EWR").click();
  const national = new Map(rows(file("national_rankings.json").marketing.overall).map((row) => [row.carrier, row]));
  const route = file("routes/IND.json");
  const dest = rows(route.destinations).find((row) => row.iata === "EWR")!.dest_id;
  const here = rows(route.carriers).filter((row) => row.dest_id === dest).sort((a, b) => Number(a.delay_15_rate) - Number(b.delay_15_rate));
  await expect(page.locator("button.rate-row")).toHaveCount(here.length);
  for (const [i, row] of here.entries()) {
    const shown = page.locator("button.rate-row").nth(i);
    await expect(shown).toContainText(`n = ${whole(Number(row.n))} flights`);
    await expect(shown.locator(".figure")).toHaveText(pct(Number(row.delayed_15_n) / Number(row.completed_n)));
    await expect(shown).toContainText(pct(Number(national.get(row.carrier)!.delay_15_rate)));
  }
  await expect(page.locator("button.rate-row", { hasText: "United" })).toContainText("6.2 points better here");
  await expect(page.locator("button.rate-row", { hasText: "Spirit" })).toContainText("Flights end May 1, 2026");
  await expect(page.locator(".rate-rows .badge")).toHaveCount(1);
  await expect(choice.getByRole("radio")).toHaveCount(3);
});

test("the reference lines are clear, and stronger than the grid", async ({ page }) => {
  await page.goto("/?origin=IND&dest=EWR&view=ranking");
  await settled(page);
  const band = await css(page, "#view", "background-color");
  const side = (selector: string, pseudo?: string) => page.locator(selector).first().evaluate((element, which) => {
    const style = getComputedStyle(element, which);
    return { width: parseFloat(style.borderLeftWidth), color: style.borderLeftColor };
  }, pseudo);
  const zero = await side("button.gap-row .gap-track", "::before"), faint = await side("button.gap-row .gap-track", "::after");
  expect(zero.width).toBe(2);
  expect(contrast(zero.color, band)).toBeGreaterThan(9);
  expect(contrast(zero.color, band)).toBeGreaterThan(3 * contrast(faint.color, band));
  await page.getByText("On IND–EWR", { exact: true }).click();
  const reference = await side(".rate-ref"), grid = await side(".rate-grid");
  expect(reference.width).toBe(2);
  expect(contrast(reference.color, band)).toBeGreaterThan(3 * contrast(grid.color, band));
  await expect(page.locator(".ref-label")).toHaveText("All airlines 16.3%");
  await page.getByText("Two airlines", { exact: true }).click();
  expect(await css(page, ".slope-axis", "stroke-width")).toBe("2px");
  expect(contrast(await css(page, ".slope-axis", "stroke"), band)).toBeGreaterThan(9);
});

test("no airline label is cut off on phones, AS+HA included", async ({ page }) => {
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const iata of ["SLC", "SEA"]) {
      await page.goto(`/?origin=${iata}&view=ranking`);
      await settled(page);
      const fits = async (selector: string, what: string) => {
        const out = await page.locator(selector).evaluateAll((items) => items.map((item) => {
          const range = document.createRange();
          range.selectNodeContents(item);
          const { left, right } = range.getBoundingClientRect();
          return { text: item.textContent, left, right };
        }).filter(({ left, right }) => left < 0 || right > innerWidth));
        expect(out, `${what} at ${width}px on ${iata}`).toEqual([]);
      };
      await expect(page.locator("button.gap-row", { hasText: "AS+HA" })).toBeVisible();
      await fits(".gap-row > span", "gap chart");
      await page.getByText(`At ${iata}`, { exact: true }).click();
      await expect(page.locator("button.rate-row", { hasText: "Alaska + Hawaiian" })).toBeVisible();
      await fits(".rate-row > span:not(.rate-track)", "airport rows");
      await page.getByText("Two airlines", { exact: true }).click();
      await page.getByRole("combobox", { name: /^Airlines/ }).click();
      const pair = page.getByRole("option", { name: /Alaska/ }).first();
      if (await pair.count()) {
        await pair.click();
        await fits(".slope svg text", "slope labels");
        const box = await page.locator(".slope svg").evaluate((svg) => {
          const frame = svg.getBoundingClientRect();
          return [...svg.querySelectorAll("text")].filter((label) => { const { left, right } = label.getBoundingClientRect(); return left < frame.left - 1 || right > frame.right + 1; }).map((label) => label.textContent);
        });
        expect(box, `clipped at ${width}px on ${iata}`).toEqual([]);
      } else await page.keyboard.press("Escape");
    }
  }
});

test("the hourly curve has headroom, and the 5 PM label stands over the 5 PM tick", async ({ page }) => {
  for (const [iata, top, hours] of [["ORD", "20", [17, 19]], ["DEN", "25", [18]], ["DFW", "20", [18]]] as const) {
    await page.goto(`/?view=domino&origin=${iata}`);
    await settled(page);
    const highest = Math.max(...rows(file("domino_chains.json").hub_curves).filter((row) => row.iata === iata && Number(row.hour) >= 5 && Number(row.hour) <= 22).map((row) => Number(row.avg_late_aircraft_delay)));
    await expect(page.locator(".y-tick").last()).toHaveText(top);
    expect(Number(top)).toBeGreaterThanOrEqual(highest * 1.15);
    await expect(page.locator(".peak-label")).toHaveText(hours.map((hour) => `${highest.toFixed(1)} at ${hour - 12} PM`));
  }
  await page.goto("/?view=domino&origin=ORD");
  await settled(page);
  const middle = (selector: string) => page.locator(selector).evaluate((label) => { const box = label.getBoundingClientRect(); return box.left + box.width / 2; });
  expect(Math.abs((await middle(".x-tick[data-hour='17']")) - (await middle(".peak-label[data-hour='17']")))).toBeLessThan(1);
  expect(Math.abs((await middle(".x-tick[data-hour='19']")) - (await middle(".peak-label[data-hour='19']")))).toBeLessThan(1);
  await expect(page.locator(".x-tick[data-hour='17']")).toHaveText("5 PM");
});

test("every hour that prints the highest value is labeled, on every hub, measure and width", async ({ page }) => {
  const curves = rows(file("domino_chains.json").hub_curves);
  const measures = [["Minutes inherited", "avg_late_aircraft_delay", 1], ["Share of delay", "late_aircraft_min_share", 100], ["15+ min late", "delay_15_rate", 100]] as const;
  const tied: string[] = [];
  for (const iata of ["ORD", "ATL", "DEN", "DFW", "CLT"]) {
    await page.goto(`/?view=domino&origin=${iata}`);
    for (const width of [1440, 1024, 768, 390, 360, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await settled(page);
      for (const [label, field, scale] of measures) {
        await page.locator(".controls").getByText(label, { exact: true }).click();
        const hours = curves.filter((row) => row.iata === iata && Number(row.hour) >= 5 && Number(row.hour) <= 22);
        const shown = (row: (typeof hours)[number]) => (Number(row[field]) * scale).toFixed(1);
        const highest = Math.max(...hours.map((row) => Number(shown(row))));
        const peaks = hours.filter((row) => Number(shown(row)) === highest).map((row) => String(row.hour));
        if (peaks.length > 1 && width === 1440) tied.push(`${iata} ${field}`);
        const state = `${iata} ${label} at ${width}px`;
        const labels = page.locator(".peak-label");
        await expect.poll(async () => (await labels.evaluateAll((all) => all.map((item) => item.getAttribute("data-hour")))).join(" "), state).toBe(peaks.join(" "));
        for (const hour of peaks) await expect(page.locator(".peak"), state).toContainText(`${Number(hour) - 12} PM`);
        const wrong = await labels.evaluateAll((all) => {
          const boxes = all.map((item) => item.getBoundingClientRect());
          const frame = all[0]!.closest("svg")!.getBoundingClientRect();
          return boxes.filter((box, i) => box.left < frame.left || box.right > frame.right || box.top < frame.top || (i > 0 && box.left < boxes[i - 1]!.right + 6)).length;
        });
        expect(wrong, `clipped or touching: ${state}`).toBe(0);
      }
    }
  }
  expect(tied).toEqual(["ORD avg_late_aircraft_delay", "CLT delay_15_rate"]);
});

test("the hourly chart says which hours it leaves out, and when one of them is higher", async ({ page }) => {
  const curves = rows(file("domino_chains.json").hub_curves);
  const note = page.locator(".overnight");
  for (const [iata, label, words] of [
    ["ORD", "Minutes inherited", "One overnight hour is higher: 16.0 min at 12 AM, on 297 flights."],
    ["DFW", "15+ min late", "One overnight hour is higher: 39.7% at 11 PM, on 490 flights."],
    ["DEN", "Minutes inherited", null],
  ] as const) {
    await page.goto(`/?view=domino&origin=${iata}`);
    await settled(page);
    await page.locator(".controls").getByText(label, { exact: true }).click();
    const left = curves.filter((row) => row.iata === iata && (Number(row.hour) < 5 || Number(row.hour) > 22)).reduce((sum, row) => sum + Number(row.n), 0);
    await expect(note).toContainText(`from 5:00 AM to 10:59 PM. ${left.toLocaleString("en-US")} overnight flights are left out.`);
    if (words) await expect(note).toContainText(words);
    else await expect(note).not.toContainText("higher");
  }
});

test("every leg card matches the export, and notes follow the data", async ({ page }) => {
  const { chains } = file("domino_chains.json");
  const labels = rows(file("airports.json").airport_labels);
  await page.goto("/?view=domino&origin=ORD");
  await settled(page);
  let count = 0;
  for (const [i, chain] of chains.entries()) {
    const button = page.locator(".chain-picker button").nth(i);
    await button.click();
    const [year, month] = chain.year_month.split("-");
    const when = `${new Date(Number(year), Number(month) - 1).toLocaleString("en-US", { month: "long" })} ${year}`;
    await expect(page.locator(".chain-title")).toContainText(`on a ${chain.weekday} in ${when}`);
    await expect(page.locator(".dusk-note")).toContainText(`Real ${when} flights by one aircraft, a ${chain.weekday}`);
    expect(await button.textContent().then((text) => text!.includes("regional airline")), chain.id).toBe(["QX", "OO", "PT"].includes(chain.operating_carrier));
    const old = labels.filter((row) => row.aliases && chain.legs.some((leg: { origin: string; dest: string }) => [leg.origin, leg.dest].includes(String(row.aliases))));
    await expect(page.locator(".code-note")).toHaveCount(old.length);
    for (const row of old) await expect(page.locator(".code-note")).toContainText(`Its code became ${row.iata} on August 1, 2026`);
    for (const [j, leg] of chain.legs.entries()) {
      count += 1;
      await page.locator(".legs button").nth(j).click();
      const card = page.locator(".leg-card");
      await expect(card).toContainText(`Leg ${leg.leg}, ${leg.origin} to ${leg.dest}`);
      await expect(card).toContainText(new RegExp(`Scheduled ${leg.crs_dep}.*Actual ${leg.actual_dep}.*Scheduled ${leg.crs_arr}.*Actual ${leg.actual_arr}`));
      const before = chain.legs[j - 1]?.arr_delay;
      if (j === 0) await expect(card.locator(".blamed")).toContainText("First flight of the day");
      else {
        await expect(card).toContainText(`Planned ${leg.sched_ground_minutes_before} min`);
        await expect(card).toContainText(`Actual ${leg.ground_minutes_before} min`);
        const was = before > 0 ? `${before} min late` : before < 0 ? `${-before} min early` : "on time";
        await expect(card.locator(".blamed")).toContainText(`Blamed ${leg.late_aircraft_delay} min, plane was ${was}`);
      }
      const clock = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
      const over = [clock(leg.crs_dep) + leg.dep_delay, clock(leg.crs_arr) + leg.arr_delay].filter((minutes) => minutes >= 1440).length;
      expect((await card.textContent())!.match(/next day/g)?.length ?? 0, `${chain.id} leg ${leg.leg}`).toBe(over);
      await expect(card).not.toContainText(/-\d/);
    }
  }
  expect(count).toBe(36);
});

test("the dusk photo is fetched only in Domino, and is really drawn", async ({ page }) => {
  const { paths, problems } = watch(page);
  const dusk = () => paths.filter((path) => path.includes("dusk")).length;
  await page.goto("/");
  await settled(page);
  for (const tab of ["Fair ranking", "Timing", "Schedule check", "Risk model"]) {
    await page.getByRole("tab", { name: tab }).click();
    await settled(page);
  }
  expect(dusk()).toBe(0);
  await page.getByRole("tab", { name: "Domino ripple" }).click();
  await page.locator(".dusk-note").scrollIntoViewIfNeeded();
  await expect.poll(dusk).toBe(1);
  // A photo has many colors. A failed decode would leave one flat color.
  const colors = await page.locator(".aircraft-day > img").evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const canvas = new OffscreenCanvas(64, 34);
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0, 64, 34);
    const { data } = context.getImageData(0, 0, 64, 34);
    const seen = new Set<string>();
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] === 255) seen.add(`${data[i]! >> 4}${data[i + 1]! >> 4}${data[i + 2]! >> 4}`);
    return seen.size;
  });
  expect(colors).toBeGreaterThan(20);
  expect(problems).toEqual([]);
});

for (const width of [1920, ...WIDTHS, 320]) {
  test(`white text over the dusk photo keeps 4.5:1 contrast at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/?view=domino");
    await settled(page);
    await page.locator(".aircraft-day > img").evaluate((image: HTMLImageElement) => { image.loading = "eager"; return image.decode(); });
    const measured = await contrastBehind(page, [".dusk-note span", ".aircraft-day h2"], ".aircraft-day > h2, .dusk-note, .dusk-note *");
    expect(measured).toHaveLength(2);
    for (const [part, value] of measured) {
      test.info().annotations.push({ type: "contrast", description: `${width} ${part} ${value.toFixed(2)}` });
      expect.soft(value, part).toBeGreaterThanOrEqual(4.5);
    }
  });
}

test("the plain-English summary repeats the page's own numbers", async ({ page }) => {
  const words = page.locator(".summary");
  for (const [from, to] of [["IND", "EWR"], ["ORD", "AUS"], ["SLC", null]] as const) {
    await page.goto(`/?origin=${from}${to ? `&dest=${to}` : ""}`);
    await settled(page);
    for (const rate of await page.locator(".glance .readouts .figure").allTextContents()) await expect(words).toContainText(`(${rate})`);
    const route = file(`routes/${from}.json`);
    const dest = to && rows(route.destinations).find((row) => row.iata === to)!.dest_id;
    const n = sum(rows(route.carriers).filter((row) => !dest || row.dest_id === dest), "n");
    await expect(words).toContainText(`Based on ${whole(n)} past nonstop flights only, Jan 2025–Oct 2026, not today's weather or connections.`);
    const shares = await page.locator(".causes-key b").allTextContents();
    await expect(words).toContainText(`with ${shares.sort((a, b) => parseFloat(b) - parseFloat(a))[0]} of delay minutes`);
  }
  await page.goto("/?origin=IND&dest=EWR&day=3");
  await settled(page);
  await expect(words).toContainText(`on Wednesdays (${await page.locator(".trip .figure").textContent()})`);
  await expect(words).toContainText("Ordinary weather is counted in air traffic.");
  await page.goto("/?origin=ORD&dest=AUS&month=7&day=5&window=afternoon_evening&hour=18");
  await settled(page);
  for (const rate of await page.locator(".trip .figure").allTextContents()) await expect(words).toContainText(rate);
  await expect(words).toContainText("with a 6 PM departure and July linked to higher odds than on a typical flight");
  await page.goto("/?origin=AUS&dest=SDF");
  await settled(page);
  await expect(words).toContainText("Only 7 flights are on record from Austin to Louisville, too few to say");
  await expect(words).not.toContainText("%");
  await page.goto("/");
  await settled(page);
  await expect(words).toHaveCount(0);
});
