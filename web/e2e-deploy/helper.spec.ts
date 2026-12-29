import { expect, test, type Page } from "@playwright/test";
import { headerGaps } from "../e2e/helpers";

const ask = async (page: Page, text: string) => {
  await page.getByRole("combobox").fill(text);
  await page.getByRole("button", { name: "Check" }).click();
};
const note = (page: Page) => page.locator(".search-note");
const calls = (page: Page) => {
  const list: string[] = [];
  page.on("request", (request) => new URL(request.url()).pathname === "/api/parse" && list.push(request.postData() ?? ""));
  return list;
};
let visitor = 0;
test.beforeEach(async ({ page }, info) => {
  await page.route("**/api/parse", (route) => route.continue({ headers: { ...route.request().headers(), "X-Test-Visitor": `browser-${info.workerIndex}-${++visitor}` } }));
  await page.goto("/");
});

test("reads a question our own parser cannot, and says so", async ({ page }) => {
  const sent = calls(page);
  await ask(page, "windy city to Austin");
  await expect(note(page)).toContainText("Read by an AI helper as Chicago ORD to Austin AUS. Change it if that's wrong.");
  await expect(page).toHaveURL(/origin=ORD&dest=AUS/);
  await expect(page).not.toHaveURL(/day=/); // the helper answered Friday, which the question never said
  expect(sent).toEqual(['{"text":"windy city to Austin"}']);
});

test("the helper's note keeps twice its old room above the title, and overlaps nothing", async ({ page }) => {
  for (const [width, height, line, pill] of [[1440, 780, 10, 20], [390, 844, 20, 24]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await ask(page, "windy city to Austin");
    await expect(note(page)).toContainText("Read by an AI helper as");
    await expect(page.locator(".glance")).toBeVisible();
    const { aboveNote, aboveTitle, belowTitle, aboveCard } = await headerGaps(page);
    expect(aboveNote, `above the note at ${width}px`).toBeCloseTo(line, 0);
    expect(aboveTitle, `above the title at ${width}px`).toBeCloseTo(2 * pill, 0);
    expect(Math.min(belowTitle, aboveCard), `below the title at ${width}px`).toBeGreaterThan(0);
  }
});

test("days, months, times and airlines the helper makes up never reach the page", async ({ page, request, baseURL }) => {
  await ask(page, "from the mile high city to the big apple");
  await expect(note(page)).toContainText(/Read by an AI helper as Denver DEN to New York (LGA|JFK|EWR)\. Change it/);
  await expect(page).toHaveURL(/origin=DEN/);
  await expect(page).not.toHaveURL(/(day|month|window|hour|carrier)=/);
  await page.clock.setFixedTime(new Date(2026, 11, 29, 12)); // a Tuesday
  await page.goto("/");
  await ask(page, "from beantown to the windy city tomorrow");
  await expect(note(page)).toContainText("Read by an AI helper as Boston BOS to Chicago ORD, Wednesday, December. Change it");
  await expect(page).toHaveURL(/month=12&day=3/);
  await expect(page).not.toHaveURL(/(window|hour|carrier)=/);
  // The endpoint strips them too, whoever asks.
  const response = await request.post("/api/parse", { data: { text: "from the mile high city to the big apple" }, headers: { Origin: baseURL!, "X-Test-Visitor": "grounding" } });
  expect(await response.json()).toEqual({ answer: { origin: "Denver", dest: "New York", weekday: null, month: null, window: null, hour: null, carrier: null } });
});

test("a state never turns into the airline that shares its name", async ({ page, request, baseURL }) => {
  await ask(page, "Seatle to Alaska");
  await expect(note(page)).toContainText("Read by an AI helper as");
  await expect(page).toHaveURL(/\?origin=SEA&state=AK$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Where in Alaska are you flying to?");
  await page.goto("/");
  await ask(page, "Honolul to American Samoa");
  await expect(page).toHaveURL(/\?origin=HNL&dest=PPG$/);
  for (const text of ["Seatle to Alaska", "Honolul to American Samoa"]) {
    const response = await request.post("/api/parse", { data: { text }, headers: { Origin: baseURL!, "X-Test-Visitor": "states" } });
    expect((await response.json()).answer, text).toMatchObject({ carrier: null });
  }
});

test("is never asked about a state our own parser can read", async ({ page }) => {
  const sent = calls(page);
  for (const [text, url] of [
    ["Seattle to Alaska", /origin=SEA&state=AK$/], ["Chicago to Florida", /origin=ORD&state=FL$/], ["Chicago to Puerto Rico", /origin=ORD&dest=SJU$/],
    ["Indianapolis to Hawaii", /origin=IND&state=HI$/], ["Honolulu to American Samoa", /origin=HNL&dest=PPG$/], ["to Alaska", /\?state=AK$/],
    ["flying United from Chicago to Florida Friday morning", /origin=ORD&state=FL&day=5.*carrier=UA$/],
  ] as const) {
    await ask(page, text);
    await expect(page).toHaveURL(url);
    await page.waitForTimeout(200);
  }
  expect(sent).toEqual([]);
});

test("is not asked when our own parser can read the question, or for personal details", async ({ page }) => {
  const sent = calls(page);
  await ask(page, "Chicago O'Hare to Austin, Friday evening");
  await expect(page).toHaveURL(/origin=ORD&dest=AUS/);
  for (const text of ["windy city me@example.com", "windy city as 555-123-4567", "Friday evening"]) {
    await ask(page, text);
    await page.waitForTimeout(300);
  }
  expect(sent).toEqual([]);
});

for (const [name, text] of [["an error", "broken town to Austin"], ["nonsense", "nonsense town to Austin"], ["an unknown place", "atlantis to Austin"], ["a slow answer", "slowly town to Austin"]] as const) {
  test(`falls back to our own reading after ${name}`, async ({ page }) => {
    const answered = page.waitForResponse("**/api/parse");
    await ask(page, text);
    if (name === "a slow answer") await expect(note(page)).toContainText("Reading your question");
    await answered;
    await expect(note(page)).toContainText(/Could not use “.+”/);
    await expect(page).toHaveURL(/dest=AUS/);
    await expect(page).not.toHaveURL(/origin=/);
  });
}

test("falls back when the limit is reached", async ({ page }) => {
  await page.route("**/api/parse", (route) => route.fulfill({ status: 429, contentType: "application/json", body: "{}" }));
  await ask(page, "windy city to Austin");
  await expect(note(page)).toContainText("Could not use “windy city”");
});

test("a late answer does not move someone who has gone elsewhere", async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/parse", async (route) => { await held; await route.fallback(); });
  await ask(page, "windy city to Austin");
  await expect(note(page)).toContainText("Reading your question");
  await page.getByRole("tab", { name: "Timing" }).click();
  const answered = page.waitForResponse("**/api/parse");
  release();
  await answered;
  await expect(note(page)).not.toContainText("Reading your question");
  await expect(page).not.toHaveURL(/origin=/);
  await expect(note(page)).not.toContainText("AI helper");
});

test("the endpoint refuses invalid requests, with its own headers", async ({ request, baseURL }) => {
  const good = { Origin: baseURL!, "Content-Type": "application/json", "X-Test-Visitor": "invalid" };
  const send = (body: string, headers = {}) => request.post("/api/parse", { data: Buffer.from(body), headers: { ...good, ...headers } });
  const cases: [string, number, Awaited<ReturnType<typeof send>>][] = [
    ["cross-origin", 403, await send('{"text":"windy city"}', { Origin: "https://evil.example" })],
    ["cross-site", 403, await send('{"text":"windy city"}', { "Sec-Fetch-Site": "cross-site" })],
    ["wrong type", 415, await send('{"text":"windy city"}', { "Content-Type": "text/plain" })],
    ["over 1 KB", 413, await send(JSON.stringify({ text: "a".repeat(1100) }))],
    ["too short", 400, await send('{"text":"ab"}')],
    ["email", 400, await send('{"text":"me@example.com to Austin"}')],
    ["long number", 400, await send('{"text":"windy city 4111 1111 1111 1111"}')],
    ["GET", 405, await request.get("/api/parse")],
    ["valid", 200, await send('{"text":"windy city DL 1234 2026"}')],
  ];
  for (const [name, status, response] of cases) {
    expect(response.status(), name).toBe(status);
    expect(response.headers(), name).toMatchObject({
      "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'",
    });
  }
});

test("the endpoint stops a visitor after 5 questions in a minute", async ({ request, baseURL }) => {
  const codes: number[] = [];
  for (let i = 0; i < 6; i++) {
    codes.push((await request.post("/api/parse", { data: { text: "windy city" }, headers: { Origin: baseURL!, "X-Test-Visitor": "limit" } })).status());
  }
  expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
});
