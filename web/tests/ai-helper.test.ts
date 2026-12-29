import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL, onRequest, overLimit, readOutput, systemPrompt, trackedVisitors, type Env } from "../functions/api/parse";
import type { AirportLabel } from "../src/exports/types";
import { ANSWER_SCHEMA, cleanAnswer, refusal, type AiAnswer } from "../src/query/aiAnswer";
import { merge } from "../src/query/aiParser";
import { ground, mentions } from "../src/query/grounding";
import { createLocalParser } from "../src/query/localParser";
import { buildPlaceIndex } from "../src/query/places";

const EMPTY: AiAnswer = { origin: null, dest: null, weekday: null, month: null, window: null, hour: null, carrier: null };
const SITE = "https://preview-1.example.pages.dev";
let visitor = 0;

interface Options { method?: string; body?: BodyInit; headers?: Record<string, string | null>; ip?: string }
function post(text: unknown, env: Env, { method = "POST", body, headers = {}, ip = `10.0.0.${++visitor}` }: Options = {}) {
  const all = { Origin: SITE, "Content-Type": "application/json", "CF-Connecting-IP": ip, ...headers };
  const request = new Request(`${SITE}/api/parse`, {
    method,
    headers: Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== null),
    body: method === "GET" ? undefined : (body ?? JSON.stringify({ text })),
  });
  return onRequest({ request, env });
}
const fake = (output: unknown) => ({ AI: { run: vi.fn<NonNullable<Env["AI"]>["run"]>(async () => output) } });
const GOOD = { ...EMPTY, origin: "Chicago", dest: "Austin", weekday: 5 };

describe("what may be sent", () => {
  it.each([
    "DL 1234 2026", "DL1234", "ua 12 to Boston", "flight AA 1 on 7/4/2026", "windy city to Austin in 2026",
    "B6 123 on 2026-07-04 at 7:30", "WN 4321 2026 from LA", "Friday 7 PM to the big apple",
  ])("allows %s", (text) => expect(refusal(text)).toBeNull());

  it.each([
    "as 5551234567", "as 555-123-4567", "as 555 123 4567", "as 123 45 6789", "123-45-6789", "4111 1111 1111 1111", "as 4111 1111 1111 1111",
    "call 555 1234", "as 555-1234", "(555) 123-4567", "+1 555.123.4567", "555–123–4567", "DL 1234 2026 5551", "DL 1234567",
    "５５５１２３４５６７", "me@example.com to Austin", "me＠example.com",
  ])("refuses %s", (text) => expect(refusal(text)).toBe("personal"));

  it("refuses very short and very long questions", () => {
    expect(refusal("  a ")).toBe("length");
    expect(refusal("a".repeat(201))).toBe("length");
    expect(refusal("a".repeat(200))).toBeNull();
  });
});

describe("answers", () => {
  it("keeps allowed values and drops everything else", () => {
    expect(cleanAnswer({ origin: " Chicago ", dest: "<b>x</b>", weekday: 9, month: "7", window: "noon", hour: 24, carrier: "XX", extra: 1 })).toEqual({ ...EMPTY, origin: "Chicago" });
    expect(cleanAnswer({ origin: "a".repeat(41), dest: "https://evil.example" })).toBeNull();
    for (const bad of [null, "text", 3, [], {}]) expect(cleanAnswer(bad)).toBeNull();
  });

  it("reads every answer shape, with or without a code fence", () => {
    const text = JSON.stringify(GOOD);
    for (const output of [
      { response: GOOD }, { response: text }, { response: `\`\`\`json\n${text}\n\`\`\`` }, { response: `\`\`\`\n${text}\`\`\`\n` },
      { choices: [{ message: { content: text } }] }, { response: null, choices: [{ message: { content: `\`\`\`json\n${text}\n\`\`\`` } }] },
    ]) expect(readOutput(output)).toEqual(GOOD);
    for (const output of [null, undefined, {}, { response: "Sure! Chicago" }, { choices: [] }]) expect(cleanAnswer(readOutput(output))).toBeNull();
  });
});

/** What a small model adds whatever its instructions say. */
const INVENTED = { weekday: 1, month: 12, window: "early_morning", hour: 6, carrier: "DL" } as const;
const NOTHING = { weekday: null, month: null, window: null, hour: null, carrier: null };

describe("details the question never mentioned", () => {
  const kept = (text: string) => {
    const answer = ground(text, { ...EMPTY, origin: "Denver", ...INVENTED })!;
    return Object.entries(answer).filter(([name, value]) => name !== "origin" && value !== null).map(([name]) => name).sort().join(" ");
  };

  it("drops an invented Monday, December, 5–9 AM and Delta, and keeps the places", () => {
    expect(ground("from the mile high city to the big apple", { origin: "Denver", dest: "New York", ...INVENTED })).toEqual({ origin: "Denver", dest: "New York", ...NOTHING });
    expect(ground("the mile high city", { ...EMPTY, ...INVENTED })).toBeNull();
  });
  it("drops each one alone when only the others are mentioned", () => {
    expect(kept("mile high city in December at 6 am on Delta")).toBe("carrier hour month window");
    expect(kept("mile high city, Monday 6am, Delta")).toBe("carrier hour weekday window");
    expect(kept("mile high city, Monday in December on Delta")).toBe("carrier month weekday");
    expect(kept("mile high city, Monday morning in December")).toBe("month weekday window"); // no exact hour without a clock time
  });

  it.each(["tomorrow", "today", "next Friday", "this sat"])("lets %s bring a date but no time", (words) => {
    expect(kept(`beantown to the windy city ${words}`)).toBe("month weekday");
  });

  it.each([
    "in July", "Dec 20", "DEC 20", "on 12/20", "7/4/2026", "2026-12-20", "at Christmas", "for Thanksgiving", "around new year's", "4th of July",
    "in may", "May 5", "next may", "Sept", "next month",
  ])("finds a month in %s", (words) => expect(mentions(`beantown to the windy city ${words}`).month).toBe(true));
  it.each(["may I fly to beantown", "May I fly to beantown", "you may want beantown", "open 24/7 to beantown", "from del mar to beantown", "JAN to beantown", "from dec to beantown", "on Friday to beantown", "early to beantown"])(
    "finds no month in %s", (text) => expect(mentions(text).month).toBe(false));

  it.each(["Fridays", "on fri", "Tues", "sat", "Sunday's flight"])("finds a weekday in %s", (words) => expect(mentions(`beantown to the windy city ${words}`).weekday).toBe(true));
  it.each(["SAT to beantown", "from sat to beantown", "beantown to SAT", "valley of the sun to beantown", "Sun City to beantown", "monterey to beantown", "a December weekend"])(
    "finds no weekday in %s", (text) => expect(mentions(text).weekday).toBe(false));

  it.each(["6 pm", "14:00", "5:30am", "6 p.m.", "6 o'clock", "noon", "midnight", "morning", "afternoon", "evenings", "at night", "red eye", "red-eye", "early", "late night", "midday", "dawn", "dusk", "tonight"])(
    "finds a time in %s", (words) => expect(mentions(`beantown to the windy city ${words}`).time).toBe(true));
  it.each(["tomorrow", "next Friday", "early December", "early in July", "at 7", "12/20", "DL 1400", "the best time"])(
    "finds no time in %s", (words) => expect(mentions(`beantown to the windy city ${words}`).time).toBe(false));

  it.each([
    ["DL", "on delta"], ["DL", "DL1234"], ["DL", "dl 12"], ["AA", "American"], ["AA", "AA"], ["AS+HA", "on AS"], ["AS+HA", "Alaska Airlines"], ["AS+HA", "Hawaiian"],
    ["UA", "united"], ["WN", "Southwest"], ["B6", "jet blue"], ["B6", "b6"], ["F9", "Frontier"], ["G4", "allegiant"], ["NK", "Spirit"],
  ])("finds %s in %s", (id, words) => expect(mentions(`beantown to the windy city ${words}`).carrier(id)).toBe(true));
  it.each([
    ["AS+HA", "as soon as I can to beantown"], ["AS+HA", "AS SOON AS I CAN TO BEANTOWN"], ["AS+HA", "beantown to Alaska"], ["AS+HA", "ha, beantown"], ["F9", "the last frontier to beantown"],
    ["UA", "anywhere in the United States"], ["AA", "American Samoa to beantown"], ["DL", "on United to beantown"],
  ])("finds no %s in %s", (id, text) => expect(mentions(text).carrier(id)).toBe(false));
});

describe("POST /api/parse", () => {
  afterEach(() => vi.useRealTimers());

  it("asks the model once with limits, and returns a cleaned answer with its own headers", async () => {
    const env = fake({ response: { ...GOOD, note: "ignored" } });
    const response = await post("windy city to Austin, Friday", env, { headers: { "Sec-Fetch-Site": "same-origin" } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ answer: GOOD });
    expect(env.AI.run).toHaveBeenCalledExactlyOnceWith(MODEL, expect.objectContaining({ max_tokens: 100, temperature: 0 }));
  });

  it("tells the model today's date in New York, and never to add what was not said", async () => {
    expect(systemPrompt(new Date("2026-12-29T17:00:00Z"))).toContain("Today is Tuesday, 2026-12-29.");
    expect(systemPrompt(new Date("2026-12-30T03:00:00Z"))).toContain("Today is Tuesday, 2026-12-29."); // already Wednesday in UTC
    expect(systemPrompt(new Date("2026-12-30T05:00:00Z"))).toContain("Today is Wednesday, 2026-12-30.");
    vi.useFakeTimers({ now: new Date("2026-12-29T17:00:00Z"), toFake: ["Date"] });
    const env = fake({ response: GOOD });
    await post("windy city to Austin", env);
    const [, input] = env.AI.run.mock.calls[0]!;
    const system = (input as { messages: { role: string; content: string }[] }).messages[0]!;
    expect(system.role).toBe("system");
    expect(system.content).toContain("Today is Tuesday, 2026-12-29.");
    expect(system.content).toMatch(/Never invent or fill in a month, weekday, window, hour or carrier .+ Leave those fields out completely\./);
    expect(ANSWER_SCHEMA.required).toEqual(["origin", "dest"]);
  });

  it("names no clock times the model could copy", () => {
    expect(systemPrompt(new Date())).not.toMatch(/\d\s*(?:AM|PM)|5[-–]9/i);
  });

  it.each([
    ["from the mile high city to the big apple", {}],
    ["from beantown to the windy city tomorrow", { weekday: 1, month: 12 }],
    ["mile high city to the big apple at 6 am on Delta", { window: "early_morning", hour: 6, carrier: "DL" }],
  ])("strips what a misbehaving model adds to: %s", async (text, said) => {
    const places = { origin: "Denver", dest: "New York" };
    const response = await post(text, fake({ response: { ...places, ...INVENTED } }));
    expect(await response.json()).toEqual({ answer: { ...places, ...NOTHING, ...said } });
  });

  it("accepts an answer that leaves fields out", () => {
    expect(cleanAnswer({ origin: "Chicago", dest: "Austin" })).toEqual({ ...EMPTY, origin: "Chicago", dest: "Austin" });
  });

  it.each([
    ["GET", 405, { method: "GET" }],
    ["another site", 403, { headers: { Origin: "https://evil.example" } }],
    ["the production site calling a preview", 403, { headers: { Origin: "https://example.pages.dev" } }],
    ["no Origin", 403, { headers: { Origin: null } }],
    ["Sec-Fetch-Site: cross-site", 403, { headers: { "Sec-Fetch-Site": "cross-site" } }],
    ["Sec-Fetch-Site: same-site", 403, { headers: { "Sec-Fetch-Site": "same-site" } }],
    ["plain text", 415, { headers: { "Content-Type": "text/plain" } }],
    ["over 1 KB", 413, { body: JSON.stringify({ text: "a".repeat(1100) }) }],
    ["over 1 KB with a false length", 413, { body: JSON.stringify({ text: "a".repeat(1100) }), headers: { "Content-Length": "10" } }],
    ["broken JSON", 400, { body: "{" }],
    ["no text", 400, { body: "{}" }],
    ["text that is not a string", 400, { body: '{"text":["a","b"]}' }],
    ["2 characters", 400, { body: '{"text":"ab"}' }],
    ["an email address", 400, { body: '{"text":"me@example.com to Austin"}' }],
    ["a phone number", 400, { body: '{"text":"as 555-123-4567"}' }],
  ] as [string, number, Options][])("refuses %s without asking the model", async (_name, status, options) => {
    const env = fake({ response: GOOD });
    const response = await post("", env, options);
    expect(response.status).toBe(status);
    expect(env.AI.run).not.toHaveBeenCalled();
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'",
    });
  });

  it("answers 503 with no binding, an error or a slow model", async () => {
    expect((await post("windy city", {})).status).toBe(503);
    expect((await post("windy city", { AI: { run: () => Promise.reject(new Error("daily limit, secret detail")) } })).status).toBe(503);
    vi.useFakeTimers();
    const slow = post("windy city", { AI: { run: () => new Promise(() => {}) } });
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
    await vi.advanceTimersByTimeAsync(2500);
    const response = await slow;
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret");
  });

  it("returns no answer when the model talks nonsense", async () => {
    expect(await (await post("windy city", fake({ response: "Happy to help!" }))).json()).toEqual({ answer: null });
  });

  it("allows 5 questions a minute per visitor", async () => {
    const env = fake({ response: GOOD });
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await post("windy city", env, { ip: "192.0.2.1" })).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
    expect((await post("windy city", env, { ip: "192.0.2.2" })).status).toBe(200);
  });

  it("forgets visitors after a minute and never tracks more than 1,000", () => {
    const start = Date.now() + 1e9;
    for (let i = 0; i < 1500; i++) overLimit(`a${i}`, start);
    expect(trackedVisitors()).toBe(1000);
    overLimit("later", start + 60_001);
    expect(trackedVisitors()).toBe(1);
  });
});

describe("joining the helper's reading to our own", () => {
  const airport = (iata: string, municipality: string): AirportLabel => ({ airport_id: 1, iata, aliases: "", name: `${municipality} Airport`, municipality, region: "US-XX", lat: 0, lon: 0 });
  const places = buildPlaceIndex([airport("ORD", "Chicago"), airport("MDW", "Chicago"), airport("AUS", "Austin"), airport("DEN", "Denver")], ["ORD", "MDW", "AUS", "DEN"]);
  const parser = createLocalParser(places);
  const join = (text: string, answer: Partial<AiAnswer>) => {
    const result = merge(text, parser.parse(text), { ...EMPTY, ...answer }, parser);
    return result && [result.origin?.iata ?? null, result.dest?.iata ?? null];
  };

  it("adds the missing airport", () => {
    expect(join("windy city to Austin", { origin: "Chicago", dest: "Austin" })).toEqual(["ORD", "AUS"]);
    expect(join("Chicgo to Astin", { origin: "Chicago", dest: "Austin" })).toEqual(["ORD", "AUS"]);
  });

  it("turns the trip around only if our own start was a guess", () => {
    expect(join("Austin from the windy city", { origin: "Chicago", dest: "Austin" })).toEqual(["ORD", "AUS"]);
    expect(join("from Austin, windy city", { origin: "Chicago", dest: "Austin" })).toBeNull();
  });

  it("rejects places we don't know, disagreements and trips to the same airport", () => {
    expect(join("windy city to Austin", { origin: "Atlantis", dest: "Austin" })).toBeNull();
    expect(join("windy city to Austin", { origin: "Chicago", dest: "Denver" })).toBeNull();
    expect(join("windy city to Austin", { origin: "Austin" })).toBeNull();
    expect(join("windy city to Austin", { weekday: 5 })).toBeNull();
  });

  it("takes no weekday from the helper for a holiday or a question about the best day", () => {
    for (const [text, flag] of [["windy city to Austin on Christmas", "exactDate"], ["best day to fly from the windy city to Austin", "asksWhen"]] as const) {
      const result = merge(text, parser.parse(text), { ...EMPTY, origin: "Chicago", dest: "Austin", weekday: 5 }, parser);
      expect(result, text).toMatchObject({ origin: { iata: "ORD" }, dest: { iata: "AUS" }, weekday: null, [flag]: true });
    }
  });

  it("keeps our own day and time, and takes nothing the question does not mention", () => {
    const text = "windy city to Austin Friday evening";
    const result = merge(text, parser.parse(text), { ...EMPTY, origin: "Chicago", weekday: 2, month: 7, hour: 6, carrier: "UA" }, parser);
    expect(result).toMatchObject({ weekday: 5, month: null, hour: 18, window: "afternoon_evening", hourIsRepresentative: true, carrier: null, unresolved: [] });
  });

  it("fills in what the question mentions in words only the helper knows", () => {
    const text = "windy city to Austin at dawn on jet blue";
    const result = merge(text, parser.parse(text), { ...EMPTY, origin: "Chicago", window: "early_morning", hour: 6, month: 3, carrier: "B6" }, parser);
    expect(result).toMatchObject({ window: "early_morning", hourIsRepresentative: true, month: null, carrier: "B6" });
  });

  it("adds no date, time or airline to nicknames, and only the date to 'tomorrow'", () => {
    const labels = [airport("DEN", "Denver"), airport("LGA", "New York"), airport("BOS", "Boston"), airport("ORD", "Chicago")];
    const clocked = createLocalParser(buildPlaceIndex(labels, ["ORD", "DEN", "LGA", "BOS"]), () => new Date(2026, 11, 29)); // a Tuesday
    const read = (text: string, origin: string, dest: string) => merge(text, clocked.parse(text), { origin, dest, ...INVENTED }, clocked);
    expect(read("from the mile high city to the big apple", "Denver", "New York")).toMatchObject({ origin: { iata: "DEN" }, dest: { iata: "LGA" }, ...NOTHING });
    expect(read("where may I fly from the mile high city to the big apple", "Denver", "New York")).toMatchObject(NOTHING);
    expect(read("from beantown to the windy city tomorrow", "Boston", "Chicago")).toMatchObject({ origin: { iata: "BOS" }, dest: { iata: "ORD" }, ...NOTHING, weekday: 3, month: 12, exactDate: true });
  });
});

describe("the browser's side", () => {
  const places = buildPlaceIndex([], []);
  const parser = createLocalParser(places);
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it("never sends personal details, stops after 10 questions, and survives any failure", async () => {
    const { askHelper } = await import("../src/query/aiParser");
    const send = vi.fn(async () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }));
    vi.stubGlobal("fetch", send);
    const ask = (text: string) => askHelper(text, parser.parse(text), parser);
    expect(await ask("me@example.com to Austin")).toBeNull();
    expect(await ask("as 555-123-4567")).toBeNull();
    expect(send).not.toHaveBeenCalled();
    send.mockRejectedValueOnce(new Error("offline"));
    for (let i = 0; i < 12; i++) expect(await ask("windy city please")).toBeNull();
    expect(send).toHaveBeenCalledTimes(10);
  });
});
