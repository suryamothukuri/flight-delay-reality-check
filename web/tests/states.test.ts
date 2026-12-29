import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onRequest, type Env } from "../functions/api/parse";
import { navigate, readUrl, writeUrl } from "../src/app/urlState";
import type { AirportLabel, RouteIndex } from "../src/exports/types";
import type { AiAnswer } from "../src/query/aiAnswer";
import { merge } from "../src/query/aiParser";
import { ground } from "../src/query/grounding";
import { createLocalParser } from "../src/query/localParser";
import { airportsIn, needsIndex, settle, startsFor } from "../src/query/pickRoute";
import { buildPlaceIndex } from "../src/query/places";
import { STATES, stateOf } from "../src/query/states";

const airport = (iata: string, municipality: string, region: string): AirportLabel => ({
  airport_id: 1, iata, aliases: iata === "DJT" ? "PBI" : "", name: `${municipality} Airport`, municipality, region: region.includes("-") ? region : `US-${region}`, lat: 0, lon: 0,
});
const labels = [
  airport("SEA", "Seattle", "WA"), airport("ORD", "Chicago", "IL"), airport("MDW", "Chicago", "IL"), airport("LGA", "New York", "NY"), airport("JFK", "New York", "NY"),
  airport("LAX", "Los Angeles", "CA"), airport("HNL", "Honolulu, Oahu", "HI"), airport("OGG", "Kahului", "HI"), airport("KOA", "Kailua-Kona", "HI"), airport("LIH", "Lihue, Kauai", "HI"),
  airport("IND", "Indianapolis", "IN"), airport("ANC", "Anchorage", "AK"), airport("FAI", "Fairbanks", "AK"), airport("WRG", "Wrangell", "AK"),
  airport("MCO", "Orlando", "FL"), airport("MIA", "Miami", "FL"), airport("DJT", "West Palm Beach", "FL"), airport("SJU", "San Juan", "PR-U-A"), airport("BQN", "Aguadilla", "PR-U-A"),
  airport("PPG", "Pago Pago", "AS-U-A"), airport("GUM", "Hagåtña", "GU-U-A"), airport("MCI", "Kansas City", "MO"), airport("ICT", "Wichita", "KS"), airport("DCA", "Washington", "DC"), airport("IAD", "Washington", "DC"),
  airport("RIC", "Richmond", "VA"), airport("CRW", "Charleston", "WV"), airport("CHS", "Charleston", "SC"), airport("PDX", "Portland", "OR"), airport("PWM", "Portland", "ME"),
];
const places = buildPlaceIndex(labels, ["SEA", "ORD", "MDW", "LGA", "JFK", "LAX", "HNL", "IND", "MCO", "MIA", "SJU", "MCI", "DCA", "IAD", "PDX"]);
const parser = createLocalParser(places, () => new Date(2026, 11, 29)); // a Tuesday
const { parse } = parser;
const index: RouteIndex = {
  SEA: { ANC: { "AS+HA": 9000, DL: 3000 }, FAI: { "AS+HA": 4000 }, WRG: { "AS+HA": 1 } },
  ORD: { MCO: { UA: 6000, AA: 4000, WN: 100 }, MIA: { AA: 8000 }, DJT: { UA: 2000 }, HNL: { UA: 900 }, OGG: { UA: 260 }, KOA: { UA: 33 }, LIH: { UA: 29 }, SJU: { UA: 2400 } },
  MDW: { MCO: { WN: 7000 }, DJT: { WN: 40 }, SJU: { WN: 98 } },
  HNL: { PPG: { "AS+HA": 198 }, OGG: { "AS+HA": 9000 } },
  IND: { SJU: { F9: 8 }, MCO: { WN: 3000 } },
  JFK: { LAX: { DL: 900 } }, LGA: { MIA: { AA: 500 } }, LAX: { BQN: { B6: 30 } },
};
const read = (text: string, from: RouteIndex | null = index) => {
  const { origin, dest, state, carrier } = settle(parse(text), from, places);
  return { from: origin?.iata, to: dest?.iata ?? state, others: origin?.alternatives ?? [], carrier };
};

describe("states and territories in a search", () => {
  it("finds every full name after 'to', and no two-letter code", () => {
    for (const [code, name] of Object.entries(STATES)) {
      if (code === "DC" || code === "GU") continue; // Washington and Guam are read as places with an airport
      expect(parse(`Chicago to ${name}`), name).toMatchObject({ origin: { iata: "ORD" }, dest: null, state: code, carrier: null, unresolved: [] });
      expect(parse(`Chicago to ${name.toLowerCase()}`).state, name).toBe(code);
    }
    for (const code of ["AK", "FL", "HI", "OR", "IN", "ME", "VA"]) expect(parse(`Chicago to ${code}`).state, code).toBeUndefined();
  });

  it("reads other names, 'the' and 'the state of'", () => {
    for (const text of ["the Virgin Islands", "USVI", "U.S. Virgin Islands"]) expect(parse(`Chicago to ${text}`), text).toMatchObject({ state: "VI", unresolved: [] });
    expect(parse("Chicago to somewhere in Florida")).toMatchObject({ state: "FL", unresolved: [] });
    expect(parse("Seattle to the state of Alaska")).toMatchObject({ state: "AK", carrier: null, unresolved: [] });
    expect(parse("to Florida from Chicago")).toMatchObject({ origin: { iata: "ORD" }, state: "FL" });
  });

  it("reads the longest name first", () => {
    expect(parse("Chicago to West Virginia")).toMatchObject({ state: "WV", unresolved: [] });
    expect(parse("Chicago to Virginia")).toMatchObject({ state: "VA", unresolved: [] });
    expect(parse("Honolulu to American Samoa")).toMatchObject({ origin: { iata: "HNL" }, state: "AS", carrier: null, unresolved: [] });
  });

  it("lets a city win over a state in its name", () => {
    expect(read("New York to Los Angeles")).toMatchObject({ from: "JFK", to: "LAX" });
    expect(parse("Chicago to New York")).toMatchObject({ dest: { iata: "LGA" } });
    expect(parse("Chicago to Kansas City")).toMatchObject({ dest: { iata: "MCI" }, unresolved: [] });
    expect(parse("Chicago to Kansas").state).toBe("KS");
    expect(parse("Chicago to Washington")).toMatchObject({ dest: { iata: "DCA", alternatives: ["IAD"] }, unresolved: [] });
    expect(parse("Chicago to Guam")).toMatchObject({ dest: { iata: "GUM" }, unresolved: [] });
    for (const text of ["Chicago to New York", "Chicago to Kansas City", "Chicago to Washington", "Chicago to Guam", "Chicago to Orlando, Florida", "Chicago to Miami Florida"]) {
      expect(parse(text).state, text).toBeUndefined();
    }
    expect(parse("Chicago to Orlando, Florida")).toMatchObject({ dest: { iata: "MCO" }, unresolved: [] });
    expect(parse("Chicago to Portland, Maine")).toMatchObject({ dest: { iata: "PWM", alternatives: [] }, unresolved: [] });
  });

  it("tells the state of Alaska from the airline", () => {
    expect(parse("Seattle to Alaska")).toMatchObject({ state: "AK", carrier: null });
    expect(parse("Alaska from Seattle to Anchorage")).toMatchObject({ origin: { iata: "SEA" }, dest: { iata: "ANC" }, carrier: "AS+HA", unresolved: [] });
    expect(parse("Seattle to Anchorage on Alaska")).toMatchObject({ dest: { iata: "ANC" }, carrier: "AS+HA", unresolved: [] });
    expect(parse("Alaska Airlines from Seattle to Alaska")).toMatchObject({ state: "AK", carrier: "AS+HA", unresolved: [] });
    expect(parse("American from Chicago to Florida")).toMatchObject({ state: "FL", carrier: "AA" });
  });

  it("asks where from when only the state is given, and never starts a trip in one", () => {
    expect(parse("to Alaska")).toMatchObject({ origin: null, dest: null, state: "AK", carrier: null });
    expect(parse("Florida to Chicago")).toMatchObject({ origin: null, dest: { iata: "ORD" }, unresolved: ["Florida"] });
    expect(parse("Florida to Chicago").state).toBeUndefined();
  });

  it("keeps the rest of the trip", () => {
    const trip = settle(parse("flying United from Chicago to Florida next Friday morning"), index, places);
    expect(trip).toMatchObject({ origin: { iata: "ORD", chosenBy: "airline" }, state: "FL", carrier: "UA", month: 1, weekday: 5, window: "early_morning", hour: 7, unresolved: [] });
  });
});

describe("settling a trip to a state", () => {
  it("starts from the city's airport with the most flights there, or where the airline flies", () => {
    expect(read("Chicago to Florida")).toEqual({ from: "ORD", to: "FL", others: ["MDW"], carrier: null });
    expect(read("Southwest from Chicago to Florida")).toEqual({ from: "MDW", to: "FL", others: ["ORD"], carrier: "WN" });
    expect(read("Chicago Midway to Florida")).toMatchObject({ from: "MDW", others: [] });
  });

  it("goes straight there when one airport has 30 flights or more", () => {
    expect(read("Chicago to Puerto Rico")).toEqual({ from: "ORD", to: "SJU", others: ["MDW"], carrier: null });
    expect(read("Honolulu to American Samoa")).toEqual({ from: "HNL", to: "PPG", others: [], carrier: null });
    expect(read("New York to Florida")).toEqual({ from: "LGA", to: "MIA", others: [], carrier: null });
    expect(read("Los Angeles to Puerto Rico").to).toBe("BQN"); // exactly 30
  });

  it("stays on the question when there is no route, or no index yet", () => {
    expect(read("Indianapolis to Hawaii")).toMatchObject({ from: "IND", to: "HI" });
    expect(read("Indianapolis to Puerto Rico")).toMatchObject({ from: "IND", to: "PR" });
    expect(read("Chicago to Puerto Rico", null)).toMatchObject({ from: "ORD", to: "PR" });
    expect(needsIndex(parse("Seattle to Alaska"))).toBe(true);
    expect(needsIndex(parse("to Alaska"))).toBe(false);
  });

  it("lists airports busiest first and sets those under 30 flights apart", () => {
    const list = (state: string, from: string) => { const { enough, few } = airportsIn(state, from, index, places); return [enough.map((x) => x.airport.iata), few.map((x) => x.airport.iata)]; };
    expect(list("AK", "SEA")).toEqual([["ANC", "FAI"], ["WRG"]]);
    expect(list("HI", "ORD")).toEqual([["HNL", "OGG", "KOA"], ["LIH"]]);
    expect(list("FL", "ORD")).toEqual([["MCO", "MIA", "DJT"], []]);
    expect(airportsIn("AK", "SEA", index, places).enough[0]!.n).toBe(12000);
    expect(startsFor("PR", index, places).map((x) => [x.airport.iata, x.n])).toEqual([["ORD", 2400], ["MDW", 98], ["LAX", 30]]);
  });
});

describe("the AI helper and states", () => {
  const NONE: AiAnswer = { origin: null, dest: null, weekday: null, month: null, window: null, hour: null, carrier: null };
  const cases = [["Seatle to Alaska", "Seattle", "Alaska", "AS+HA", "SEA", "AK"], ["Honolul to American Samoa", "Honolulu", "American Samoa", "AA", "HNL", "AS"]] as const;

  it.each(cases)("never lets %s bring an airline", async (text, origin, dest, carrier, from, state) => {
    const answer = { ...NONE, origin, dest, carrier };
    expect(ground(text, answer)).toEqual({ ...answer, carrier: null });
    const env: Env = { AI: { run: vi.fn(async () => ({ response: answer })) } };
    const response = await onRequest({ env, request: new Request("https://x.pages.dev/api/parse", { method: "POST", headers: { Origin: "https://x.pages.dev", "Content-Type": "application/json", "CF-Connecting-IP": `10.9.0.${from}` }, body: JSON.stringify({ text }) }) });
    expect(await response.json()).toEqual({ answer: { ...answer, carrier: null } });
    // Even if the endpoint let it through, the browser drops it.
    expect(merge(text, parse(text), answer, parser)).toMatchObject({ origin: { iata: from }, state, carrier: null, unresolved: [] });
  });

  it("does not let the helper swap the state for another place", () => {
    const text = "Seatle to Alaska";
    expect(merge(text, parse(text), { ...NONE, origin: "Seattle", dest: "Florida" }, parser)?.state).not.toBe("FL");
  });
});

describe("a state in a link", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is read and written, and gives way to an airport", () => {
    expect(readUrl("?origin=SEA&state=ak")).toMatchObject({ origin: "SEA", state: "AK", dest: null });
    expect(writeUrl(readUrl("?origin=SEA&state=AK&day=5"))).toBe("?origin=SEA&state=AK&day=5");
    for (const bad of ["?state=XX", "?state=toString", "?state=", "?dest=ANC&state=AK"]) expect(readUrl(bad).state, bad).toBeNull();
  });

  it("goes away once a destination is chosen, and the rest stays", () => {
    const pushState = vi.fn(), replaceState = vi.fn();
    vi.stubGlobal("window", { location: { search: "?origin=ORD&state=FL&day=5&carrier=UA", pathname: "/" }, history: { pushState, replaceState }, dispatchEvent: vi.fn() });
    navigate({ dest: "MCO" });
    expect(pushState).toHaveBeenLastCalledWith(null, "", "/?origin=ORD&dest=MCO&day=5&carrier=UA");
    navigate({ dest: null });
    expect(pushState).toHaveBeenLastCalledWith(null, "", "/?origin=ORD&day=5&carrier=UA");
    navigate({ dest: "SJU" }, true);
    expect(replaceState).toHaveBeenCalledOnce();
  });
});

// The real files, when `npm run sync-data` has made them. CI has no data.
const data = new URL("../public/data/", import.meta.url);
describe.skipIf(!existsSync(new URL("route_index.json", data)))("with the synced data (local only)", () => {
  const load = () => {
    const file = (name: string) => JSON.parse(readFileSync(new URL(name, data), "utf8"));
    const { airport_labels: table, airports } = file("airports.json");
    const all: AirportLabel[] = table.rows.map((row: unknown[]) => Object.fromEntries(table.columns.map((name: string, i: number) => [name, row[i]])));
    const known = buildPlaceIndex(all, airports.map((hub: { iata: string }) => hub.iata));
    return { all, places: known, index: file("route_index.json") as RouteIndex, parser: createLocalParser(known) };
  };

  it("has an airport in every state and territory but Delaware, with West Palm Beach in Florida", () => {
    const { all } = load();
    const found = new Set(all.map(stateOf));
    expect(Object.keys(STATES).filter((code) => !found.has(code))).toEqual(["DE"]);
    expect([...found].filter((code) => !STATES[code])).toEqual([]);
    expect(all.filter((item) => item.iata === "DJT").map((item) => [stateOf(item), item.aliases])).toEqual([["FL", "PBI"]]);
  });

  it("reads every state name with the real airport list too, but Guam and Washington as places", () => {
    const { parser: own } = load();
    const read = Object.entries(STATES).filter(([code]) => code !== "DC").map(([code, name]) => [code, own.parse(`Chicago to ${name}`)] as const);
    expect(read.filter(([code, query]) => query.state !== code || query.dest || query.unresolved.length).map(([code]) => code)).toEqual(["GU"]);
    expect(own.parse("Chicago to Guam").dest?.iata).toBe("GUM");
  });

  it("opens the airports the routes files say", () => {
    const { places: known, index: real, parser: own } = load();
    const pick = (text: string) => { const { origin, dest, state, carrier } = settle(own.parse(text), real, known); return [origin?.iata, dest?.iata ?? state, carrier].filter(Boolean).join(" "); };
    expect([
      "Seattle to Alaska", "Chicago to Hawaii", "Chicago to Puerto Rico", "Chicago to Florida", "Southwest from Chicago to Florida", "Honolulu to American Samoa",
      "Indianapolis to Hawaii", "New York to Los Angeles", "Alaska from Seattle to Anchorage", "Chicago to Virginia", "Chicago to West Virginia", "Chicago to Kansas City",
    ].map(pick)).toEqual([
      "SEA AK", "ORD HI", "ORD SJU", "ORD FL", "MDW FL WN", "HNL PPG", "IND HI", "JFK LAX", "SEA ANC AS+HA", "ORD VA", expect.stringMatching(/^ORD (WV|CRW)$/), "ORD MCI",
    ]);
    const codes = (state: string, from: string) => airportsIn(state, from, real, known).enough.map((item) => item.airport.iata);
    expect(codes("AK", "SEA")).toEqual(["ANC", "FAI", "JNU", "KTN", "SIT"]);
    expect(codes("HI", "ORD")).toEqual(["HNL", "OGG", "KOA"]);
    expect(codes("PR", "ORD")).toEqual(["SJU"]);
    expect(codes("HI", "IND")).toEqual([]);
    expect(codes("FL", "ORD")).toHaveLength(12);
    expect(codes("FL", "ORD")).toContain("DJT");
  });
});
