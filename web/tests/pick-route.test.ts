import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AirportLabel, RouteIndex } from "../src/exports/types";
import { createLocalParser } from "../src/query/localParser";
import { pickPair } from "../src/query/pickRoute";
import { buildPlaceIndex } from "../src/query/places";

const airport = (iata: string, municipality: string, region: string): AirportLabel => ({
  airport_id: 1, iata, aliases: "", name: `${municipality} Airport`, municipality, region: `US-${region}`, lat: 0, lon: 0,
});
const labels = [
  airport("LGA", "New York", "NY"), airport("JFK", "New York", "NY"), airport("EWR", "Newark", "NJ"), airport("LAX", "Los Angeles", "CA"),
  airport("SFO", "San Francisco", "CA"), airport("OAK", "Oakland", "CA"), airport("ORD", "Chicago", "IL"), airport("MDW", "Chicago", "IL"),
  airport("AUS", "Austin", "TX"), airport("DAL", "Dallas", "TX"), airport("DFW", "Dallas-Fort Worth", "TX"), airport("IAH", "Houston", "TX"), airport("HOU", "Houston", "TX"),
];
const places = buildPlaceIndex(labels, ["LGA", "JFK", "EWR", "LAX", "SFO", "ORD", "MDW", "AUS", "DAL", "DFW", "IAH", "HOU"]);
const { parse } = createLocalParser(places);
// Like the real network: LaGuardia flies to Chicago but not to California.
const index: RouteIndex = {
  JFK: { LAX: { DL: 900, B6: 800, AA: 700 }, SFO: { DL: 500, B6: 400, UA: 0 }, ORD: { DL: 90, AA: 80 } },
  EWR: { LAX: { UA: 1200 }, SFO: { UA: 850 }, ORD: { UA: 900 } },
  LGA: { ORD: { AA: 1500, UA: 1400 }, MDW: { WN: 300 } },
  LAX: { JFK: { DL: 910, B6: 790 }, EWR: { UA: 1190 } },
  ORD: { LGA: { AA: 1510, UA: 1390 }, JFK: { DL: 85 }, EWR: { UA: 890 }, AUS: { UA: 2678, AA: 2512, WN: 388 } },
  MDW: { AUS: { WN: 2541 }, LGA: { WN: 310 } },
  DAL: { HOU: { WN: 3000 } }, DFW: { IAH: { AA: 3500, UA: 1000 }, HOU: { AA: 1100 } },
};
const read = (text: string, from: RouteIndex | null = index) => {
  const { origin, dest } = pickPair(parse(text), from);
  return { trip: `${origin?.iata}-${dest?.iata}`, others: [origin?.alternatives, dest?.alternatives], by: origin?.chosenBy ?? dest?.chosenBy };
};

describe("picking the airports a city pair is really flown from", () => {
  it("picks the busiest pair that is flown nonstop, not the busiest airport", () => {
    expect(read("New York to Los Angeles")).toEqual({ trip: "JFK-LAX", others: [["EWR"], []], by: "busiest" });
    expect(read("Los Angeles to New York")).toEqual({ trip: "LAX-JFK", others: [[], ["EWR"]], by: "busiest" });
    expect(read("New York to San Francisco").trip).toBe("JFK-SFO");
  });

  it("compares every pair when both cities have several airports", () => {
    expect(read("Chicago to New York")).toEqual({ trip: "ORD-LGA", others: [["MDW"], ["EWR", "JFK"]], by: "busiest" });
    expect(read("New York to Chicago").trip).toBe("LGA-ORD");
  });

  it("lets a named airline decide, and falls back to the busiest pair if it flies none", () => {
    expect(read("Southwest from Chicago to Austin")).toEqual({ trip: "MDW-AUS", others: [["ORD"], []], by: "airline" });
    expect(read("United from New York to Los Angeles")).toMatchObject({ trip: "EWR-LAX", by: "airline" });
    expect(read("Southwest from New York to Los Angeles")).toMatchObject({ trip: "JFK-LAX", by: "busiest" });
  });

  it("respects an airport named as such", () => {
    expect(read("LaGuardia to Los Angeles")).toEqual({ trip: "LGA-LAX", others: [[], []], by: undefined });
    expect(read("New York JFK to Chicago O'Hare")).toEqual({ trip: "JFK-ORD", others: [[], []], by: undefined });
    expect(read("Chicago Midway to Chicago O'Hare")).toEqual({ trip: "MDW-ORD", others: [[], []], by: undefined });
    expect(read("New York LaGuardia to Chicago")).toEqual({ trip: "LGA-ORD", others: [[], ["MDW"]], by: "busiest" });
  });

  it("changes nothing without an index, a second city or a flown pair, and keeps the rest of the trip", () => {
    for (const text of ["New York to Los Angeles", "Chicago to New York"]) expect(pickPair(parse(text), null)).toEqual(parse(text));
    for (const text of ["New York", "to Chicago", "Oakland to Houston"]) expect(pickPair(parse(text), index)).toEqual(parse(text));
    const trip = "Chicago to New York on United, Friday evening in July";
    expect(pickPair(parse(trip), index)).toMatchObject({ month: 7, weekday: 5, window: "afternoon_evening", hour: 18, carrier: "UA", unresolved: [] });
  });

  // The real file, when `npm run sync-data` has made it. CI has no data.
  const data = new URL("../public/data/", import.meta.url);
  it.skipIf(!existsSync(new URL("route_index.json", data)))("gives the airports really flown most, with the synced data (local only)", () => {
    const file = (name: string) => JSON.parse(readFileSync(new URL(name, data), "utf8"));
    const { airport_labels: table, airports } = file("airports.json");
    const all: AirportLabel[] = table.rows.map((row: unknown[]) => Object.fromEntries(table.columns.map((name: string, i: number) => [name, row[i]])));
    const real = createLocalParser(buildPlaceIndex(all, airports.map((hub: { iata: string }) => hub.iata)));
    const pick = (text: string) => { const { origin, dest } = pickPair(real.parse(text), file("route_index.json")); return `${origin?.iata}-${dest?.iata}`; };
    expect([
      "New York to Los Angeles", "Los Angeles to New York", "New York to San Francisco", "Chicago to New York", "Chicago to Austin",
      "Southwest from Chicago to Austin", "United from New York to Los Angeles", "LaGuardia to Chicago Midway", "Chicago Midway to Chicago O'Hare",
    ].map(pick)).toEqual(["JFK-LAX", "LAX-JFK", "JFK-SFO", "ORD-LGA", "ORD-AUS", "MDW-AUS", "EWR-LAX", "LGA-MDW", "MDW-ORD"]);
  });
});
