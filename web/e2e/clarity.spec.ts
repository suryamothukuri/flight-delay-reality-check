import { expect, test, type Page } from "@playwright/test";
import { file, headerGaps, linesFrom, modelChance, pct, rows, settled, sum, watch, whole } from "./helpers";

const open = async (page: Page, url: string) => {
  await page.goto(url);
  await settled(page);
};
const ask = async (page: Page, text: string) => {
  await page.getByRole("combobox", { name: "Search a route" }).fill(text);
  await page.keyboard.press("Enter");
};
const TRIP = "month=7&day=5&window=afternoon_evening&hour=18";
const note = (page: Page) => page.locator(".search-note");

test.describe("the top of the page", () => {
  test("the tabs are on screen at 1440 × 780 after a search", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 780 });
    const visible = async (what: string) => {
      await settled(page);
      const bottom = await page.locator(".tabs").evaluate((tabs) => tabs.getBoundingClientRect().bottom + scrollY);
      expect(bottom, what).toBeLessThanOrEqual(780);
    };
    for (const url of ["/?origin=ORD", "/?origin=IND&dest=EWR", "/?origin=ORD&dest=AUS&carrier=UA", "/?origin=ORD&dest=AUS&carrier=DL", "/?origin=IND&dest=EWR&day=3", `/?origin=ORD&dest=AUS&${TRIP}`]) {
      await page.goto(url);
      await visible(url);
    }
    for (const url of ["/", "/?origin=PBI", "/?origin=HNL&dest=GUM"]) {
      await page.goto(url);
      await visible(url);
    }
    for (const text of ["United from Chicago to Austin, Friday evening in July", "Delta from New York to San Francisco, Friday evening in July", "Spirit from Chicago to New York on Wednesday", "United from Chicago to Austin next Friday evening in December", "United from Chicago to Austin, Christmas evening"]) {
      await page.goto("/");
      await settled(page);
      await ask(page, text);
      await expect(note(page)).toContainText("Showing");
      await visible(text);
    }
  });

  test("the logo, airport note, title, facts, card and tabs share one left edge, with room between them", async ({ page }) => {
    for (const [width, height, room] of [[1440, 780, 20], [1440, 900, 24], [1024, 900, 24], [768, 900, 24], [390, 844, 24], [320, 700, 24]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/");
      await settled(page);
      await ask(page, "United from Chicago to Austin");
      await expect(note(page)).toContainText("Showing ORD for Chicago, where United flies most");
      await settled(page);
      const parts = await page.evaluate(() => [".wordmark svg", ".command", ".search-note", ".hero h1", ".hero p:not(.search-note)", ".glance", ".tabs button"].map((selector) => {
        const { left, top, bottom } = document.querySelector(selector)!.getBoundingClientRect();
        return { selector, left, top, bottom };
      }));
      const [mark, search, pill, title] = parts as [typeof parts[0], typeof parts[0], typeof parts[0], typeof parts[0]];
      // On wide screens the search box sits beside the logo.
      for (const part of parts.filter(({ selector }) => selector !== ".command" || width <= 1100)) {
        expect(Math.abs(part.left - mark!.left), `${part.selector} at ${width}px`).toBeLessThan(0.5);
      }
      expect(pill!.top - search!.bottom, `search to note at ${width}px`).toBeGreaterThanOrEqual(room);
      expect(title!.top - pill!.bottom, `note to title at ${width}px`).toBeGreaterThanOrEqual(room);
    }
  });

  // The distances before they were doubled: from the line under the search box to the title or a note, and from a note to the title.
  for (const [width, height, line, pill] of [[1440, 780, 10, 20], [1280, 720, 10, 20], [1440, 900, 18, 24], [1920, 1000, 18, 24], [1024, 900, 24, 24], [768, 900, 24, 24], [390, 844, 20, 24], [320, 700, 20, 24]] as const) {
    test(`the title has twice its old room above it, and nothing overlaps, at ${width} × ${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const check = async (what: string, noted: boolean) => {
        await expect(note(page)).toHaveCount(noted ? 1 : 0);
        await settled(page);
        const { aboveNote, aboveTitle, belowTitle, aboveCard } = await headerGaps(page);
        expect(aboveTitle, `above the title: ${what}`).toBeCloseTo(2 * (noted ? pill : line), 0);
        if (noted) expect(aboveNote, `above the note: ${what}`).toBeCloseTo(line, 0);
        expect(Math.min(belowTitle, aboveCard), `below the title: ${what}`).toBeGreaterThan(0);
      };
      for (const url of ["/", "/?origin=IND&dest=EWR", "/?origin=ORD", "/?origin=SEA&state=AK", "/?origin=IND&state=HI", "/?state=AK", "/?origin=PBI", "/?origin=GUM&dest=HNL"]) {
        await open(page, url);
        await check(url, false);
      }
      await page.goto("/");
      for (const text of ["New York to Los Angeles", "Chicago to Florida", "United from Chicago to Austin, Christmas evening", "Chicgo to Austin"]) {
        await ask(page, text);
        await expect(note(page)).toContainText(text.startsWith("Chicgo") ? "Could not use" : "Showing");
        await check(text, true);
      }
    });
  }

  test("the longest searches fit at 1440 × 780 with the doubled gap, and only their card is tighter", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 780 });
    const inside = () => page.locator(".glance").evaluate((card) => { const { paddingTop, paddingBottom, rowGap } = getComputedStyle(card); return [paddingTop, paddingBottom, rowGap]; });
    for (const text of ["United from Chicago to Austin, Friday evening in July", "Delta from New York to San Francisco, Friday evening in July", "United from Chicago to Austin next Friday evening in December", "United from Chicago to Austin, Christmas evening"]) {
      await page.goto("/");
      await settled(page);
      await ask(page, text);
      await expect(note(page)).toContainText("Showing");
      await expect(page.locator(".trip")).toBeVisible();
      await settled(page);
      expect((await headerGaps(page)).aboveTitle, text).toBeCloseTo(40, 0);
      expect(await inside(), text).toEqual(["12px", "12px", "8px"]);
      for (const tab of await page.getByRole("tab").all()) await expect(tab, text).toBeInViewport({ ratio: 1 });
    }
    // No yellow box, or a taller or narrower window: as before.
    await open(page, "/?origin=ORD&dest=AUS&carrier=UA");
    expect(await inside()).toEqual(["16px", "16px", "12px"]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, `/?origin=ORD&dest=AUS&${TRIP}`);
    expect(await inside()).toEqual(["24px", "24px", "16px"]);
    await page.setViewportSize({ width: 390, height: 780 });
    expect(await inside()).toEqual(["20px", "20px", "20px"]);
  });

  test("the airport note is a box that can be seen, and its text is readable", async ({ page }) => {
    await open(page, "/");
    await ask(page, "United from Chicago to Austin");
    const [text, box] = await note(page).evaluate((element) => [getComputedStyle(element).color, getComputedStyle(element).backgroundColor]);
    const light = (color: string) => {
      const [r, g, b] = color.match(/\d+/g)!.map((value) => Number(value) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    expect(ratio(light(text!), light(box!))).toBeGreaterThanOrEqual(7);
    expect(ratio(light(box!), light("rgb(10, 42, 94)")), "against the header navy").toBeGreaterThanOrEqual(1.4);
  });

  test("no exact figure appears twice, and the takeaway has none", async ({ page }) => {
    for (const url of ["/?origin=IND&dest=EWR", "/?origin=ORD&dest=AUS", "/?origin=SLC", "/?origin=ORD&dest=AUS&carrier=UA", `/?origin=ORD&dest=AUS&${TRIP}&carrier=UA`, "/?origin=IND&dest=EWR&day=3&carrier=DL"]) {
      await open(page, url);
      await expect(page.locator(".summary")).toHaveText(/^About \d in \d+ flights land late, .+ the typical U\.S\. flight\. Biggest reported cause: .+\.$/);
      await expect(page.locator(".summary")).not.toContainText(/%|\d{3}/);
      const words = `${await page.locator(".hero").innerText()}\n${await page.locator(".glance").innerText()}`;
      const figures = words.match(/\d[\d,]*\.\d%|\d{1,3}(,\d{3})+|\b\d{3}\b/g)!;
      expect(figures.filter((figure, i) => figures.indexOf(figure) !== i), url).toEqual([]);
    }
    await open(page, "/?origin=AUS&dest=SDF");
    await expect(page.locator(".summary")).toHaveText("Too few flights are on record from Austin to Louisville to say what usually happens.");
  });

  test("an airline that was searched for gets its own rate, and the boxes say they cover all airlines", async ({ page }) => {
    const line = page.locator(".airline-line");
    const gap = (carrier: string) => Math.abs(Number(rows(file("national_rankings.json").marketing.matched).find((row) => row.carrier === carrier)!.matched_gap) * 100).toFixed(1);
    const route = file("routes/ORD.json");
    const dest = rows(route.destinations).find((row) => row.iata === "AUS")!.dest_id;
    const united = rows(route.carriers).filter((row) => row.dest_id === dest && row.carrier === "UA");
    await open(page, "/?origin=ORD&dest=AUS&carrier=UA");
    await expect(line).toContainText(`United on ORD–AUS: ${pct(sum(united, "delayed_15_n") / sum(united, "completed_n"))} land 15+ minutes late, of ${whole(sum(united, "completed_n"))} completed flights.`);
    await expect(line).toContainText(`Nationwide, not just here: United is late less often than its rivals on the same routes, months and times, by ${gap("UA")} points.`);
    await expect(page.locator(".covers")).toHaveText("All airlines on ORD–AUS");
    // The label sits between the airline's rate and the boxes it describes.
    const tops = await page.locator(".airline-line, .covers, .readouts").evaluateAll((parts) => parts.map((part) => [part.className.split(" ")[0], part.getBoundingClientRect().top] as const));
    expect([...tops].sort((a, b) => a[1] - b[1]).map(([name]) => name)).toEqual(["airline-line", "covers", "readouts"]);
    await open(page, "/?origin=ORD&carrier=UA");
    await expect(line).toContainText("United from ORD:");
    await expect(page.locator(".covers")).toHaveText("All airlines from ORD");
    await open(page, "/?carrier=WN");
    await expect(line).toContainText("Southwest nationwide:");
    await open(page, "/?origin=IND&dest=EWR&carrier=NK");
    await expect(line).toContainText("Its flights ended May 1, 2026.");
    await open(page, "/?origin=ORD&dest=AUS");
    await expect(line).toHaveCount(0);
    await expect(page.locator(".covers")).toHaveCount(0);
  });

  test("an airline that does not fly the route is announced at the top", async ({ page }) => {
    await open(page, "/");
    await ask(page, "ORD to AUS on Delta");
    await expect(page.locator(".airline-line.missing [role=status]")).toHaveText("Delta does not fly ORD–AUS nonstop in this data. The numbers below cover all airlines.");
    await expect(page.locator(".airline-line")).toContainText("Nationwide, not just here: Delta is late");
    await expect(page.locator(".covers")).toHaveText("All airlines on ORD–AUS");
  });
});

test.describe("cities with several airports", () => {
  test("a search opens the pair that is flown most, and says so", async ({ page }) => {
    // Added up here from the exported route files.
    const flights = (from: string, to: string) => {
      const route = file(`routes/${from}.json`);
      const dest = rows(route.destinations).find((row) => row.iata === to);
      return dest ? Number(dest.n) : 0;
    };
    const cases = [
      ["New York to Los Angeles", ["JFK", "LGA", "EWR"], ["LAX"]], ["Los Angeles to New York", ["LAX"], ["JFK", "LGA", "EWR"]],
      ["New York to San Francisco", ["JFK", "LGA", "EWR"], ["SFO"]], ["Chicago to New York", ["ORD", "MDW"], ["JFK", "LGA", "EWR"]],
    ] as const;
    for (const [text, origins, dests] of cases) {
      await open(page, "/");
      await ask(page, text);
      await expect(note(page)).toContainText("the busiest nonstop route.");
      const url = new URL(page.url()).searchParams;
      const pairs = origins.flatMap((from) => dests.map((to) => ({ from, to, n: flights(from, to) }))).sort((a, b) => b.n - a.n);
      expect([url.get("origin"), url.get("dest")], text).toEqual([pairs[0]!.from, pairs[0]!.to]);
      // Only airports that really fly the route are offered.
      for (const code of await note(page).getByRole("button").allTextContents()) {
        expect(pairs.some((pair) => pair.n > 0 && [pair.from, pair.to].includes(code as never)), `${text}: ${code}`).toBe(true);
      }
    }
  });

  test("a named airport is respected, and a named airline decides", async ({ page }) => {
    for (const [text, query] of [
      ["LaGuardia to Chicago Midway", "origin=LGA&dest=MDW"], ["Chicago Midway to Chicago O'Hare", "origin=MDW&dest=ORD"],
      ["Southwest from Chicago to Austin", "origin=MDW&dest=AUS"], ["United from New York to Los Angeles", "origin=EWR&dest=LAX"],
    ] as const) {
      await open(page, "/");
      await ask(page, text);
      await expect(page, text).toHaveURL(new RegExp(query));
    }
    await expect(note(page)).toHaveText("Showing EWR for Newark, where United flies most. Switch to JFK");
  });

  test("switching airports keeps the airline, month, day and time", async ({ page }) => {
    await open(page, "/");
    await ask(page, "Chicago to New York on United, Friday evening in July");
    await expect(page).toHaveURL(/origin=ORD/);
    const before = new URL(page.url()).searchParams;
    const other = note(page).getByRole("button").last();
    const code = (await other.textContent())!;
    await other.click();
    await expect(page).toHaveURL(new RegExp(`=${code}(&|$)`));
    const after = new URL(page.url()).searchParams;
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const key of ["month", "day", "window", "hour", "carrier"]) {
      expect(after.get(key), key).not.toBeNull();
      expect(after.get(key), key).toBe(before.get(key));
    }
  });

  test("a pasted search waits for a slow route index, and works without one", async ({ page }) => {
    await page.route("**/data/route_index.json*", async (route) => {
      await new Promise((done) => setTimeout(done, 1200));
      await route.continue();
    });
    await page.goto("/");
    await page.getByRole("combobox", { name: "Search a route" }).fill("New York to Los Angeles");
    await page.getByRole("button", { name: "Check" }).click();
    await expect(page).toHaveURL(/origin=/);
    await expect(page).toHaveURL(/origin=JFK&dest=LAX/); // never a stop at the default airport first
    await page.unroute("**/data/route_index.json*");
    await page.route("**/data/route_index.json*", (route) => route.fulfill({ status: 503 }));
    await page.goto("/");
    await ask(page, "New York to Los Angeles");
    await expect(page).toHaveURL(/dest=LAX/);
    await expect(note(page)).toContainText(/Showing \w{3} for New York\. Switch to/);
  });

  test("the index is fetched once, when the box is used, and never for a link", async ({ page }) => {
    const { paths, problems } = watch(page);
    const fetched = () => paths.filter((path) => path.endsWith("route_index.json")).length;
    await open(page, "/?origin=LGA&dest=ORD");
    expect(fetched()).toBe(0);
    await expect(page).toHaveURL(/origin=LGA&dest=ORD/);
    await page.getByRole("combobox", { name: "Search a route" }).focus();
    await expect.poll(fetched).toBe(1);
    await ask(page, "New York to Los Angeles");
    await expect(page).toHaveURL(/origin=JFK/);
    await settled(page);
    expect(fetched()).toBe(1);
    expect(problems).toEqual([]);
  });
});

/** The rows for ORD–AUS in one of O'Hare's tables. */
const toAustin = (table: string) => {
  const route = file("routes/ORD.json");
  const { dest_id: id } = rows(route.destinations).find((row) => row.iata === "AUS")!;
  return rows(route[table]).filter((row) => row.dest_id === id);
};

/** Texts in the map list's first row that do not fit their box. */
const cutOff = (page: Page) => page.locator(".map-list li.yours").evaluate((row) => {
  const cell = row.querySelector<HTMLElement>("button > span:nth-child(2)")!, small = cell.querySelector("small")!;
  const box = cell.getBoundingClientRect(), text = small.getBoundingClientRect();
  return [
    cell.scrollWidth > cell.clientWidth && `city: ${cell.textContent}`, cell.scrollHeight > row.clientHeight + 1 && "too tall",
    (text.width === 0 || text.right > box.right + 0.5 || text.bottom > row.getBoundingClientRect().bottom + 0.5) && "Your route",
  ].filter(Boolean);
});

test.describe("dates and best days", () => {
  test("'best day' opens the route on the Timing tab, not Dayton", async ({ page }) => {
    await open(page, "/");
    await ask(page, "Best day to fly from Denver to Seattle");
    await expect(page).toHaveURL("/?origin=DEN&dest=SEA&view=timing");
    await expect(page.getByRole("heading", { name: "Best and worst times, DEN–SEA" })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Denver to Seattle");
    await expect(note(page)).toHaveCount(0);
  });

  test("a date or holiday shows its whole month and says so, until the dates are cleared", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-29T15:00:00Z"));
    for (const [text, month, day] of [["Dec 20", "December", ""], ["Christmas", "December", ""], ["July 4", "July", ""], ["next Friday", "January", "&day=5"]] as const) {
      await open(page, "/");
      await ask(page, `Denver to Seattle ${text}`);
      await expect(page).toHaveURL(`/?origin=DEN&dest=SEA&month=${{ December: 12, July: 7, January: 1 }[month]}${day}`);
      await expect(note(page)).toHaveText(`Exact dates and holidays aren't split out separately—showing all of ${month}.`);
      await expect(page.locator(".once")).toHaveCount(month === "December" ? 1 : 0);
    }
    await page.getByRole("button", { name: "Clear dates" }).click();
    await expect(note(page)).toHaveCount(0);
  });

  test("November and December say that the data has only one of each", async ({ page }) => {
    for (const [month, words] of [[12, "Only one December is in this data (Dec 2025)."], [11, "Only one November is in this data (Nov 2025)."], [10, null]] as const) {
      for (const more of ["", "&day=5&window=afternoon_evening&hour=18"]) {
        for (const width of [1440, 390, 320]) {
          await page.setViewportSize({ width, height: 780 });
          await open(page, `/?origin=ORD&dest=AUS&month=${month}${more}`);
          if (words === null) await expect(page.locator(".once")).toHaveCount(0);
          else await expect(page.locator(".once")).toHaveText(words);
          const spill = await page.locator(".trip").evaluate((box) => [...box.querySelectorAll("*")].filter((item) => item.getBoundingClientRect().right > box.getBoundingClientRect().right + 0.5).length);
          expect(spill, `${month}${more} at ${width}px`).toBe(0);
        }
      }
    }
  });

  test("an airport picked from the list is never read as a weekday", async ({ page }) => {
    await open(page, "/");
    await page.getByRole("combobox").fill("San Anton");
    await page.getByRole("option", { name: /SAT/ }).click();
    await expect(page).toHaveURL("/?origin=SAT");
  });
});

test("link previews have their tags, and the picture has the stated size", async ({ page, request }) => {
  await page.goto("/");
  const tags = Object.fromEntries(await page.locator("meta[property^='og:'], meta[name^='twitter:']").evaluateAll((list) => list.map((tag) => [tag.getAttribute("property") ?? tag.getAttribute("name"), tag.getAttribute("content")])));
  const home = "https://flight-delay-reality-check.pages.dev/";
  expect(tags).toMatchObject({
    "og:type": "website", "og:site_name": "Flight-Delay Reality Check", "og:url": home, "og:image": `${home}og-image.png`,
    "og:image:type": "image/png", "og:image:width": "1200", "og:image:height": "630", "twitter:card": "summary_large_image",
  });
  expect(tags["og:title"]!.length).toBeLessThan(60);
  expect(tags["og:description"]!.length).toBeLessThan(160);
  expect(tags["og:image:alt"]).toBeTruthy();
  const image = await request.get("/og-image.png");
  expect(image.headers()["content-type"]).toBe("image/png");
  const body = await image.body();
  expect([body.toString("latin1", 1, 4), body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual(["PNG", 1200, 630]);
  expect(body.length).toBeLessThan(1e6);
});

test.describe("tabs", () => {
  test("'Your route' and the longest city names fit on their own lines", async ({ page }) => {
    for (const [width, height] of [[1440, 780], [1280, 720], [1024, 900], [768, 900], [390, 844], [360, 800], [320, 700]] as const) {
      await page.setViewportSize({ width, height });
      for (const url of ["/?origin=ORD&dest=AUS", "/?origin=ORD&dest=MSP", "/?origin=ATL&dest=DFW"]) {
        await open(page, url);
        expect(await cutOff(page), `${url} at ${width}px`).toEqual([]);
      }
    }
  });

  test("small Timing cells are faded, and the legend says why", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "/?origin=ORD&dest=AUS&view=timing");
    await expect(page.locator("[data-timing-note]")).toContainText("Faded boxes have under 100 flights and are left out of Lowest and Highest.");
    const cells = toAustin("heatmap");
    const windows = ["early_morning", "midday", "afternoon_evening", "late_night"];
    // How strong the color is near the left edge of each cell, read from the pixels drawn.
    const shot = `data:image/png;base64,${(await page.locator(".heat canvas").screenshot()).toString("base64")}`;
    const strength = await page.evaluate(async ([url, places]) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true })!;
      context.drawImage(image, 0, 0);
      const [w, h] = [(image.width - 52) / 4, (image.height - 36) / 7];
      return places.map(([slot, day]) => {
        const [r, g, b] = context.getImageData(48 + (slot! + 0.08) * w, 32 + (day! + 0.3) * h, 1, 1).data;
        return Math.max(r!, g!, b!) - Math.min(r!, g!, b!);
      });
    }, [shot, cells.map((row) => [windows.indexOf(String(row.dep_window)), Number(row.weekday) - 1])] as const);
    const small = cells.map((row) => Number(row.completed_n) < 100);
    expect(small.filter(Boolean).length).toBeGreaterThan(0);
    for (const [i, value] of strength.entries()) {
      if (small[i]) expect(value, JSON.stringify(cells[i])).toBeLessThan(30);
      else expect(value, JSON.stringify(cells[i])).toBeGreaterThan(50);
    }
  });

  test("the route's airlines open with the caveat and count completed flights", async ({ page }) => {
    await open(page, "/?origin=ORD&dest=AUS&carrier=UA&view=ranking");
    const caveat = page.locator("[data-caveat]");
    await expect(caveat).toHaveText("Not adjusted for month or time of day: these are actual late rates over all 22 months.");
    const top = (selector: string) => page.locator(selector).first().evaluate((element) => element.getBoundingClientRect().top);
    expect(await top("[data-caveat]")).toBeLessThan(await top(".rate-rows"));
    expect(await top("[data-caveat]")).toBeGreaterThan(await top("#view .segmented"));
    const completed = whole(sum(toAustin("carriers").filter((row) => row.carrier === "UA"), "completed_n"));
    await expect(page.locator(".airline-line")).toContainText(`of ${completed} completed flights`);
    await expect(page.locator("button.rate-row", { hasText: "United" })).toContainText(`${completed} completed flights`);
  });

  test("Schedule check asks the question its first line answers", async ({ page }) => {
    for (const [url, title, answer] of [
      ["/?origin=ORD&dest=AUS&view=schedule", "Did airlines pad Chicago to Austin?", /^Barely\. Airlines on ORD–AUS/],
      ["/?origin=ORD&view=schedule", "Did airlines pad flights from Chicago?", /^(Yes|No|Some did)\./],
    ] as const) {
      await open(page, url);
      await expect(page.locator("#view h2").first()).toHaveText(title);
      await expect(page.locator("#view .answer")).toHaveText(answer);
    }
  });

  test("the map list shows the chosen destination first, in both orders", async ({ page }) => {
    const small = rows(file("routes/ORD.json").destinations).sort((a, b) => Number(b.n) - Number(a.n))[150]!;
    for (const to of ["AUS", String(small.iata)]) {
      await open(page, `/?origin=ORD&dest=${to}`);
      for (const order of ["Busiest", "Most often late"]) {
        await page.getByText(order, { exact: true }).click();
        const first = page.locator(".map-list li").first();
        await expect(first, order).toContainText(to);
        await expect(first).toContainText("Your route");
        await expect(first).toBeInViewport({ ratio: 1 });
        expect(await cutOff(page)).toEqual([]);
        await expect(page.locator(".map-list li.yours")).toHaveCount(1);
      }
    }
  });

  test("the nine-step legends fit on phones", async ({ page }) => {
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [url, selector] of [["/?origin=ORD&dest=AUS", ".map .legend li"], ["/?origin=LAX&dest=BZN&view=timing", ".heat .legend li"]] as const) {
        await open(page, url);
        const wrong = await page.locator(selector).evaluateAll((items) => {
          const boxes = items.map((item) => ({ text: item.textContent, box: item.getBoundingClientRect() }));
          const card = items[0]!.parentElement!.getBoundingClientRect();
          return boxes.filter(({ box }, i) => box.right > card.right + 0.5 || box.height > 30 || boxes.some((other, j) => j < i && box.left < other.box.right && other.box.left < box.right && box.top < other.box.bottom && other.box.top < box.bottom)).map(({ text }) => text);
        });
        expect(wrong, `${url} at ${width}px`).toEqual([]);
        expect(await page.locator(selector).count()).toBeGreaterThanOrEqual(9);
      }
    }
  });

  test("fair ranking starts again on each new route, and offers the Hawaii filter only where it matters", async ({ page }) => {
    const filter = page.getByText("Without inter-island Hawaii", { exact: true });
    for (const [url, count] of [["/?view=ranking", 1], ["/?origin=ORD&dest=AUS&view=ranking", 0], ["/?origin=ORD&dest=HNL&view=ranking", 1], ["/?origin=HNL&dest=OGG&view=ranking", 1], ["/?origin=ORD&view=ranking", 0]] as const) {
      await open(page, url);
      await page.getByText("Matched gap", { exact: true }).click();
      await expect(filter, url).toHaveCount(count);
    }
    await open(page, "/?origin=ORD&dest=AUS&view=ranking");
    await page.getByText("Matched gap", { exact: true }).click();
    await expect(page.locator(".legend")).toContainText("Flies ORD–AUSOn your route");
    // "More often late" and "on your route" never share a color.
    const color = (selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(await color(".gap-row i.worse")).not.toBe(await color(".gap-row .here-tag"));
    expect(await color(".legend i.worse")).toBe(await color(".gap-row i.worse"));
    await ask(page, "IND to EWR");
    await expect(page.getByRole("radio", { name: "On IND–EWR" })).toBeChecked();
  });

  test("Domino opens on a day that visits the airport, or says it does not", async ({ page }) => {
    const { chains } = file("domino_chains.json");
    const chainNote = page.locator(".chain-note");
    await open(page, "/?origin=ORD&dest=AUS&view=domino");
    await expect(chainNote).toHaveText(/^None of our 7 example days visits Chicago \(ORD\) or Austin \(AUS\)\. This example shows an aircraft that started in .+ \([A-Z]{3}\)\.$/);
    for (const [query, code] of [["origin=ATL", "ATL"], ["origin=ORD&dest=MSP", "MSP"], ["origin=IND&dest=EWR", "IND"]] as const) {
      await open(page, `/?${query}&view=domino`);
      const shown = await page.locator(".chain-picker button").evaluateAll((all) => all.findIndex((item) => item.getAttribute("aria-pressed") === "true"));
      expect(chains[shown].legs.some((leg: { origin: string; dest: string }) => [leg.origin, leg.dest].includes(code)), query).toBe(true);
      await expect(chainNote).toContainText(new RegExp(`^This aircraft stopped at .*\\(${code}\\) that day\\.$`));
    }
    await open(page, "/?view=domino");
    await expect(chainNote).toHaveCount(0);
    await page.getByText("Show the numbers as a table").last().click();
    expect(await page.locator(".chain .data-table").textContent()).not.toMatch(/\d:\d\d(?! [AP]M)/);
  });

  test("the Schedule check answer is computed from the table under it", async ({ page }) => {
    await open(page, "/?view=schedule");
    await page.getByText("Airlines", { exact: true }).click();
    await page.getByText("Show the numbers as a table").click();
    const answers: string[] = [];
    for (const label of ["All flights", "Same route and month"]) {
      await page.getByText(label, { exact: true }).click();
      const table = (await page.locator(".data-table tbody tr").evaluateAll((list) => list.map((row) => [...row.children].map((cell) => cell.textContent!.replace("−", "-")))))
        .map((cells) => ({ name: cells[0]!, plan: Number(cells[6]), flown: Number(cells[7]) })).filter((row) => !Number.isNaN(row.plan + row.flown));
      const pad = (row: (typeof table)[number]) => row.plan - row.flown;
      const most = table.reduce((best, row) => (pad(row) > pad(best) ? row : best));
      const answer = (await page.locator(".answer").textContent())!;
      const [, count, of] = /(\d) of (\d) airlines/.exec(answer)!;
      // The table prints one decimal, so a gap can be 0.1 off from the unrounded one.
      expect(Number(of)).toBe(table.length);
      expect(Number(count)).toBeGreaterThanOrEqual(table.filter((row) => row.plan > 0 && pad(row) >= 1.05).length);
      expect(Number(count)).toBeLessThanOrEqual(table.filter((row) => row.plan > 0 && pad(row) >= 0.85).length);
      const [, name, plan, flown] = /needed\. (.+) added ([\d.]+) minutes? to its schedule, while its flights took only ([\d.]+) minutes? longer\.$/.exec(answer)!;
      expect(most.name).toContain(name);
      expect([Number(plan), Number(flown)]).toEqual([most.plan, most.flown]);
      answers.push(`${name} ${plan}/${flown}`);
    }
    // Both readings of American are right: all its flights, then the same routes and months only.
    expect(answers).toEqual(["American 5.6/2.7", "American 3.7/0.8"]);
    await open(page, "/?origin=ORD&dest=AUS&view=schedule");
    await expect(page.locator(".answer")).toContainText("Airlines on ORD–AUS");
    const row = page.locator("button.dumb-row[aria-current]");
    for (const value of (await page.locator(".answer").textContent())!.match(/\d+\.\d/g)!) await expect(row).toContainText(value);
  });

  test("Risk model starts from an average flight, and only choices that were made are switched on", async ({ page }) => {
    const route = file("routes/IND.json");
    const dest = rows(route.destinations).find((row) => row.iata === "EWR")!;
    const ends = { origin_airport_id: route.airport_id, dest_airport_id: dest.dest_id };
    const value = page.locator("[data-estimate] data").first();
    const on = () => page.getByRole("switch").evaluateAll((all) => all.map((item) => item.getAttribute("aria-checked") === "true"));
    await open(page, "/?origin=IND&dest=EWR&view=risk");
    expect(await on()).toEqual([false, false, false, false]);
    await expect(page.getByRole("switch", { disabled: true })).toHaveCount(4);
    await expect(value).toHaveAttribute("value", modelChance("is_delay_15", ends, Number(dest.distance)).toFixed(5));
    await expect(page.locator(".averaged")).toContainText("You have not chosen 4 things, so this uses an average hour, month, airline and weekday.");
    await expect(page.locator(".estimate")).toContainText("The model knows each airport but not this exact route");
    for (const name of ["Airline", "Month", "Weekday", "Scheduled departure"]) await expect(page.getByRole("combobox", { name: new RegExp(`^${name}`) })).toContainText("Average");
    // Picking one switches only that one on. Setting it back to Average switches it off.
    const month = page.getByRole("combobox", { name: /^Month/ });
    await month.click();
    await page.getByRole("option", { name: "July" }).click();
    expect(await on()).toEqual([false, true, false, false]);
    await expect(value).toHaveAttribute("value", modelChance("is_delay_15", { ...ends, month: 7 }, Number(dest.distance)).toFixed(5));
    await month.click();
    await page.getByRole("option", { name: "Average" }).click();
    await expect(page).not.toHaveURL(/month=/);
    expect(await on()).toEqual([false, false, false, false]);
    await expect(page.locator(".estimate")).not.toContainText("0 in 10");
  });

  test("the accuracy tab leads with one sentence, and lists only real misses", async ({ page }) => {
    const model = file("model_eval.json");
    await open(page, "/?view=risk");
    await page.getByText("Accuracy", { exact: true }).click();
    for (const [label, target] of [["15+ min late", "is_delay_15"], ["3+ hours late or canceled", "is_severe_3hr_or_cancel"]] as const) {
      await page.locator("#view").getByText(label, { exact: true }).click();
      const groups = rows(model.calibration).filter((row) => row.target === target && row.model === "boosted").sort((a, b) => Number(a.bin) - Number(b.bin));
      const furthest = Math.max(...groups.map((row) => Math.abs(Number(row.observed_rate) - Number(row.mean_predicted_rate)))) * 100;
      const lede = page.locator(".lede");
      await expect(lede).toContainText(`within ${Math.ceil(furthest)} points of its prediction`);
      expect((await lede.boundingBox())!.y).toBeLessThan((await page.locator(".accuracy").boundingBox())!.y);
      const slices = rows(model.slices).filter((row) => row.target === target && row.model === "boosted");
      const expected = [["2026-09", "September 2026"], ["WN", "Southwest"], ["NK", "Spirit, until May 1"]].filter(([slice]) => {
        const row = slices.find((item) => item.slice === slice)!;
        const [guess, real] = [Number(row.mean_predicted_rate), Number(row.observed_rate)];
        return Math.abs(real - guess) >= Math.max(0.2 * guess, 0.003);
      }).map(([, name]) => name);
      await expect(page.locator(".drift li > span:first-child")).toHaveText(expected as string[]);
    }
    await expect(page.locator(".drift")).not.toContainText("Southwest"); // 2.0% predicted, 1.8% happened
  });
});

test.describe("map boxes for Alaska, Hawaii and the islands", () => {
  const BOXES = ["Alaska", "Hawaii", "Puerto Rico and U.S. Virgin Islands"];
  const names = (page: Page) => page.locator(".inset-label").allTextContents();

  test("Guam and American Samoa appear only from airports that fly there", async ({ page }) => {
    const labels = new Map(rows(file("airports.json").airport_labels).map((row) => [row.airport_id, String(row.region)]));
    const flies = (iata: string, regions: RegExp) => rows(file(`routes/${iata}.json`).destinations).some((row) => regions.test(labels.get(row.dest_id)!));
    const hubs: string[] = file("airports.json").airports.map((hub: { iata: string }) => hub.iata);
    expect(hubs.filter((iata) => flies(iata, /^(GU|MP)-/))).toEqual(["HNL"]);
    expect(hubs.filter((iata) => flies(iata, /^AS-/))).toEqual(["HNL"]);
    for (const [url, expected] of [["/", BOXES], ["/?origin=ORD", BOXES], ["/?origin=LAX", BOXES], ["/?origin=SJU", BOXES], ["/?origin=HNL", [...BOXES, "Guam", "American Samoa"]]] as const) {
      await open(page, url);
      expect(await names(page), url).toEqual(expected);
      expect((await page.locator(".inset").getAttribute("d"))!.match(/M/g), url).toHaveLength(expected.length);
    }
  });

  test("box names fit, touch nothing and stay readable at every size", async ({ page }) => {
    for (const [width, height] of [[1440, 780], [1280, 720], [768, 900], [390, 844], [360, 800], [320, 700]] as const) {
      await page.setViewportSize({ width, height });
      for (const url of ["/", "/?origin=ORD", "/?origin=HNL", "/?origin=MIA&dest=SJU", "/?origin=SJU"]) {
        await open(page, url);
        const found = await page.locator(".map svg").evaluate((svg) => {
          const frame = svg.getBoundingClientRect();
          const box = (element: Element) => ({ text: element.textContent!, ...element.getBoundingClientRect().toJSON() as DOMRect });
          const names = [...svg.querySelectorAll(".inset-label")].map(box);
          const others = [...svg.querySelectorAll(".code-label, .pill rect")].map(box);
          const over = (a: DOMRect, b: DOMRect) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 3 && b.top < a.bottom - 3;
          return {
            size: Math.min(...names.map((name) => name.height)),
            outside: names.filter((name) => name.left < frame.left - 0.5 || name.right > frame.right + 0.5 || name.bottom > frame.bottom + 0.5 || name.top < frame.top).map((name) => name.text),
            touching: names.flatMap((a, i) => [...others, ...names.slice(i + 1)].filter((b) => over(a, b)).map((b) => `${a.text} / ${b.text}`)),
            color: getComputedStyle(svg.querySelector(".inset-label")!).fill,
          };
        });
        expect(found, `${width}px ${url}`).toMatchObject({ outside: [], touching: [], color: "rgb(26, 20, 70)" }); // navy on sky: 9:1
        expect(found.size, `text height at ${width}px`).toBeGreaterThanOrEqual(width < 390 ? 10 : 12);
        const caption = page.locator(".map svg + .map-caption");
        await expect(caption).toHaveText("Alaska, Hawaii and the islands are moved and not to scale.");
        const [text, legend] = [(await caption.boundingBox())!, (await page.locator(".map .legend").boundingBox())!];
        expect(text.x + text.width, `caption at ${width}px`).toBeLessThanOrEqual(width);
        expect(text.y + text.height, `caption above the legend at ${width}px`).toBeLessThanOrEqual(legend.y);
      }
    }
  });

  test("no line goes to a box, but its dots still work. Honolulu and San Juan keep every line", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1100 });
    for (const iata of ["ORD", "IND", "SEA", "MIA", "HNL", "SJU"]) {
      await open(page, `/?origin=${iata}`);
      await expect(page.locator(".dot-mark")).toHaveCount(file(`routes/${iata}.json`).destinations.rows.length);
      await expect(page.locator(".arc")).toHaveCount(linesFrom(iata));
      const all = file(`routes/${iata}.json`).destinations.rows.length;
      expect(linesFrom(iata) === all, `${iata} keeps every line`).toBe(["HNL", "SJU"].includes(iata));
    }
    await open(page, "/?origin=ORD");
    const at = rows(file("routes/ORD.json").destinations).sort((a, b) => Number(b.n) - Number(a.n)).findIndex((row) => row.iata === "HNL");
    const dot = page.locator(".dot-mark").nth(at);
    await dot.hover();
    await expect(page.locator(".map-headline")).toContainText("ORD to HNL flights");
    await expect(page.locator(".arc.picked")).toHaveCount(0);
    await dot.click();
    await expect(page).toHaveURL(/origin=ORD&dest=HNL/);
    await expect(page.locator(".map-list li.yours")).toContainText("HNL");
    // The faint national network leaves the boxes alone too: no line reaches below the mainland's southern tip on the left.
    await open(page, "/");
    const ends = (await page.locator(".network").getAttribute("d"))!.split("M").filter(Boolean).flatMap((line) => line.split(/[LQ ]/).map((point) => point.split(",").map(Number) as [number, number]));
    expect(ends.length).toBeGreaterThan(1000);
    expect(ends.filter(([x, y]) => (x < 357 && y > 427) || (x > 813 && y > 470))).toEqual([]);
  });
});

test("the search box says which airports are covered, in line with the page", async ({ page }) => {
  for (const [width, height] of [[1440, 780], [1280, 720], [1024, 900], [390, 844], [320, 700]] as const) {
    await page.setViewportSize({ width, height });
    await open(page, "/");
    const scope = page.getByText("Flights from the 50 busiest U.S. airports.", { exact: true });
    await expect(scope).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Search a route" })).toHaveAccessibleDescription("Flights from the 50 busiest U.S. airports.");
    const [line, search, mark, link] = await Promise.all([scope, page.locator(".command"), page.locator(".wordmark"), page.locator(".top > .link")].map(async (part) => (await part.boundingBox())!));
    const gap = line!.y - (search!.y + search!.height);
    expect(gap, `under the box at ${width}px`).toBeGreaterThanOrEqual(3);
    expect(gap, `close to the box at ${width}px`).toBeLessThanOrEqual(10);
    // Wide screens: under the typed words. Narrow ones: on the page margin.
    const typed = await page.getByRole("combobox").evaluate((input) => input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingLeft));
    expect(Math.abs(line!.x - (width > 1100 ? typed : mark!.x)), `left edge at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(link!.y + link!.height / 2 - (mark!.y + mark!.height / 2)), `header row at ${width}px`).toBeLessThanOrEqual(2);
    expect((await page.locator(".hero h1").boundingBox())!.y - (line!.y + line!.height), `room above the title at ${width}px`).toBeGreaterThanOrEqual(8);
  }
});

test("Guam is found by name, as a destination and on its own", async ({ page }) => {
  for (const text of ["Guam", "guam"]) {
    await open(page, "/");
    await ask(page, text);
    await expect(page.locator("h1")).toHaveText("Departures from Guam are not covered");
    await expect(page.locator(".notice")).toContainText("GUM is outside the 50 busiest airports we cover as starting points. Flights into it are covered.");
    await expect(note(page)).toHaveCount(0); // nothing was left over
  }
  const flights = sum(rows(file("routes/HNL.json").carriers).filter((row) => row.dest_id === rows(file("airports.json").airport_labels).find((label) => label.iata === "GUM")!.airport_id), "n");
  await page.locator(".chips button", { hasText: `HNL Honolulu, Oahu ${whole(flights)} flights` }).click();
  await expect(page.locator("h1")).toHaveText("Honolulu, Oahu to Guam");
  for (const text of ["Honolulu to Guam", "HNL to GUM"]) {
    await open(page, "/");
    await ask(page, text);
    await expect(page).toHaveURL(/origin=HNL&dest=GUM/);
    await expect(page.locator("h1")).toHaveText("Honolulu, Oahu to Guam");
    await expect(page.locator(".hero")).toContainText(`${whole(flights)} nonstop flights`);
    await expect(page.locator(".map-list li.yours")).toContainText("Guam");
  }
});

test("Details counts completed flights and uses plain words for typical and long delays", async ({ page }) => {
  const airlines = toAustin("carriers").sort((a, b) => Number(b.n) - Number(a.n));
  const all = (name: string) => whole(sum(airlines, name));
  const united = airlines.find((row) => row.carrier === "UA")!;
  const say = (value: unknown) => String(Math.round(Number(value))).replace("-", "−");
  for (const [width, height] of [[1440, 780], [390, 844], [320, 700]] as const) {
    await page.setViewportSize({ width, height });
    await open(page, "/?origin=ORD&dest=AUS");
    await page.getByRole("button", { name: "Details" }).click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.locator(".facts > div").first()).toHaveText(`Completed flights${all("completed_n")}of ${all("n")} scheduled${all("cancelled_n")} canceled, ${all("diverted_n")} diverted`);
    expect(await sheet.locator(".delays thead th").allTextContents()).toEqual(["Airline", "Completed flights", "Typical", "9 in 10 within", "19 in 20 within"]);
    expect(await sheet.locator(".delays tbody tr").evaluateAll((list) => list.map((row) => [...row.children].slice(1).map((cell) => cell.textContent)))).toEqual(
      airlines.map((row) => [whole(Number(row.completed_n)), say(row.arr_delay_p50), say(row.arr_delay_p90), say(row.arr_delay_p95)]));
    await expect(sheet).not.toContainText(/\bp(50|90|95)\b/i);
    const cut = await sheet.evaluate((dialog) => ({ sideways: dialog.scrollWidth - dialog.clientWidth, tall: Math.max(...[...dialog.querySelectorAll(".delays thead th")].map((cell) => cell.getBoundingClientRect().height)) }));
    expect(cut.sideways, `sideways at ${width}px`).toBeLessThanOrEqual(0);
    expect(cut.tall, `heading height at ${width}px`).toBeLessThanOrEqual(75); // three lines at most
  }
  // United's own panel: 2,651 completed, not 2,678.
  await page.setViewportSize({ width: 1440, height: 780 });
  await open(page, "/?origin=ORD&dest=AUS&view=ranking");
  await page.locator("#view button", { hasText: "United" }).first().click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.locator(".facts > div").first()).toContainText(`Completed flights${whole(Number(united.completed_n))}of ${whole(Number(united.n))} scheduled`);
  expect(whole(Number(united.completed_n))).toBe("2,651");
  await expect(sheet).toContainText("Typical (half arrive sooner)");
  await expect(sheet).toContainText("9 in 10 flights within");
  await expect(sheet).toContainText("19 in 20 flights within");
  await expect(sheet).not.toContainText(/\bp(50|90|95)\b/i);
});
