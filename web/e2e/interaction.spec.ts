import { expect, test } from "@playwright/test";
import { settled, watch } from "./helpers";

const box = { name: "Search a route" };

test("search works from the keyboard alone", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const input = page.getByRole("combobox", box);
  await expect(input).toBeFocused();
  await page.keyboard.type("chic");
  await expect(page.getByRole("option").first()).toContainText("ORDChicago, IL");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/origin=ORD/);
  await expect(input).toHaveValue("ORD to ");
  await page.keyboard.type("austin");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Chicago to Austin");
});

test("PBI explains why departures are missing and offers flights into DJT", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  await page.getByRole("combobox", box).fill("PBI to Chicago");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Departures from West Palm Beach are not covered");
  await expect(page.locator(".notice")).toContainText("PBI became DJT on August 18, 2026. It ranks 53rd");
  await page.locator(".notice").getByRole("button", { name: /^ATL Atlanta/ }).click();
  await expect(page).toHaveURL(/origin=ATL&dest=DJT/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Atlanta to West Palm Beach");
});

test("odd links are handled in words", async ({ page }) => {
  const { problems } = watch(page);
  for (const [url, text] of [
    ["/?origin=ZZZ", "We don't know an airport called ZZZ"],
    ["/?dest=MIA", "Where are you flying to Miami from?"],
    ["/?origin=HNL&dest=PIT", "No nonstop flights from HNL to Pittsburgh"],
    ["/?origin=ORD&dest=AUS&month=99&day=x&hour=-1&view=nope&carrier=toString", "Chicago to Austin"],
  ] as const) {
    await page.goto(url);
    await expect(page.locator("main")).toContainText(text);
    await settled(page); // leaving mid-download would count as a failed request
  }
  expect(problems).toEqual([]);
});

test("tabs, map list and panels work from the keyboard", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  await page.getByRole("tab", { name: "Map" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Fair ranking" })).toBeFocused();
  await expect(page).toHaveURL(/view=ranking/);
  const row = page.locator("button.gap-row").first();
  await row.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog");
  await expect(panel).toContainText("United");
  await expect(panel.getByRole("button", { name: "Close" })).toBeFocused();
  await expect(panel).toContainText("choose not to travel");
  await expect(panel).toContainText("involuntary downgrade");
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(row).toBeFocused();
});

test("pickers work from the keyboard and update the link", async ({ page }) => {
  await page.goto("/?origin=ORD&dest=AUS&view=risk");
  await settled(page);
  await page.getByRole("combobox", { name: /^Month/ }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type("dec");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/month=12/);
  await expect(page.getByRole("combobox", { name: /^Month/ })).toContainText("December");
});

test("map and heatmap clicks update the page", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto("/");
  await settled(page);
  await page.locator(".dot-mark", { has: page.locator("circle") }).nth(2).click();
  await expect(page).toHaveURL(/origin=DEN/);
  await page.goto("/?origin=ORD&dest=AUS&view=timing");
  await settled(page);
  const { width } = (await page.locator("canvas").boundingBox())!;
  await page.locator("canvas").click({ position: { x: 48 + (width - 52) * 0.625, y: 60 } }); // middle of the third of four columns
  await expect(page.getByRole("dialog")).toContainText("Monday, 3–9 PM");
});

test("the tab and its band share a color, which fades calmly or not at all with reduced motion", async ({ page }) => {
  const bands = { Map: "#7cc4f2", "Fair ranking": "#1a1446", "Domino ripple": "#e9e7f7", Timing: "#dceffb", "Schedule check": "#0b4a86", "Risk model": "#ffc629" };
  const style = (name: "backgroundColor" | "transitionDuration") => page.locator("#view").evaluate((view, key) => getComputedStyle(view)[key], name);
  await page.goto("/");
  await settled(page);
  expect(await style("transitionDuration")).toBe("0.2s");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await style("transitionDuration")).toBe("0s");
  for (const [name, hex] of Object.entries(bands)) {
    const tab = page.getByRole("tab", { name });
    await tab.click();
    await settled(page);
    const rgb = `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
    expect(await style("backgroundColor"), name).toBe(rgb);
    expect(await tab.evaluate((button) => getComputedStyle(button).backgroundColor), name).toBe(rgb);
  }
});

test("the search hint fits, and clears the Check button", async ({ page }) => {
  for (const width of [1440, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    await settled(page);
    const box = await page.getByRole("combobox", { name: "Search a route" }).evaluate((element) => {
      const input = element as HTMLInputElement;
      input.value = input.placeholder; // scrollWidth measures typed text, not the hint
      const button = input.form!.querySelector("button")!;
      return { cut: input.scrollWidth - input.clientWidth, gap: button.getBoundingClientRect().left - input.getBoundingClientRect().right };
    });
    expect(box.cut, `hint cut off at ${width}px`).toBeLessThanOrEqual(0);
    expect(box.gap, `button overlap at ${width}px`).toBeGreaterThanOrEqual(0);
  }
});

test("See why stays beside the estimate without widening the page", async ({ page }) => {
  const trips = [
    "/?origin=ORD&dest=AUS&month=7&day=5&window=afternoon_evening&hour=18", // "standing in for 3–9 PM"
    "/?origin=SEA&dest=HNL&month=9&day=3&window=late_night&hour=22&carrier=AS%2BHA", // the longest names
    "/?origin=ORD&dest=AUS&month=9&day=3&window=midday&hour=11", // an exact hour, nothing standing in
  ];
  for (const width of [1440, 1024, 768, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const url of trips) {
      await page.goto(url);
      await settled(page);
      const link = page.getByRole("button", { name: "See why" });
      await expect(link).toBeVisible();
      const { apart, right, overflow } = await link.evaluate((button) => {
        const words = button.parentElement!.querySelector("small")!.getBoundingClientRect(), own = button.getBoundingClientRect();
        return { apart: words.bottom <= own.top || words.top >= own.bottom, right: own.right, overflow: document.documentElement.scrollWidth - window.innerWidth };
      });
      expect(apart, `See why on another line at ${width}px`).toBe(false);
      expect(right).toBeLessThanOrEqual(width);
      expect(overflow, `sideways overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});

test("route labels of a six-leg day do not run into each other", async ({ page }) => {
  for (const width of [1440, 1024, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/?view=domino");
    await settled(page);
    for (const chain of await page.locator(".chain-picker button").all()) {
      await chain.click();
      const spill = await page.locator(".legs li").evaluateAll((legs) =>
        legs.flatMap((leg) => [...leg.querySelectorAll(".mono, .keep")].map((label) => label.getBoundingClientRect().right - leg.getBoundingClientRect().right)));
      expect(Math.max(...spill), `label wider than its leg at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});
