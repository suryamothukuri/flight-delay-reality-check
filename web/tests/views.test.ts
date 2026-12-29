import { describe, expect, it } from "vitest";
import { summarize, type SummaryInput } from "../src/app/summary";
import { oneIn, roughly } from "../src/lib/odds";
import { clockLabel } from "../src/lib/time";
import { axisTicks, blamedWords, chainNote, cityFinder, isRegional, nextDay, oldCodes, openingChain, overnight, peakLabels, tiedPeaks } from "../src/views/dominoData";
import { hereInWords, longDate, pointsHere, rateBounds } from "../src/views/rankingData";

describe("domino helpers", () => {
  it("counts overnight flights, and names an overnight hour only if it is higher and has enough flights", () => {
    const point = (hour: number, n: number, late: number, low_sample = false) => ({ hour, n, low_sample, avg_late_aircraft_delay: late });
    const day = [point(5, 100, 2), point(17, 100, 15.1), point(22, 100, 9)];
    const odd = overnight([point(0, 297, 16), ...day, point(23, 40, 15.5)], "avg_late_aircraft_delay");
    expect([odd.flights, odd.higher?.hour]).toEqual([337, 0]);
    expect(overnight([point(3, 12, 40, true), ...day, point(23, 50, 15.1)], "avg_late_aircraft_delay")).toEqual({ flights: 62, higher: undefined });
  });
  it("finds every hour that prints the highest value, in order", () => {
    const points = [[16, 12.5], [17, 15.1], [18, 14.3], [19, 15.1], [20, null]].map(([hour, late]) => ({ hour: hour!, late: late! as number | null }));
    const hours = (rows: typeof points, words: (value: number) => string) => tiedPeaks(rows, (point) => point.late, words).map((point) => point.hour);
    expect(hours(points, (value) => value.toFixed(1))).toEqual([17, 19]);
    // CLT: 33.56% and 33.62% both print as 33.6%.
    expect(hours([{ hour: 18, late: 0.3356 }, { hour: 19, late: 0.3301 }, { hour: 20, late: 0.3362 }], (value) => `${(value * 100).toFixed(1)}%`)).toEqual([18, 20]);
    expect(hours(points.slice(0, 2), (value) => value.toFixed(1))).toEqual([17]);
    expect(hours([{ hour: 5, late: null }], String)).toEqual([]);
  });

  it("gives each peak its own label, or one shared label when they would touch, inside the chart", () => {
    const wide = (peaks: number) => (peaks === 1 ? 100 : 160);
    expect(peakLabels([500, 620], wide, [0, 1000])).toEqual([{ peaks: [0], x: 500 }, { peaks: [1], x: 620 }]);
    expect(peakLabels([230, 260], wide, [0, 340])).toEqual([{ peaks: [0, 1], x: 245 }]);
    expect(peakLabels([190, 213], wide, [0, 260])).toEqual([{ peaks: [0, 1], x: 180 }]);
    expect(peakLabels([990], wide, [0, 1000])).toEqual([{ peaks: [0], x: 950 }]);
  });

  it("leaves at least 15% of room above the highest point, on round steps", () => {
    expect(axisTicks(15.1)).toEqual([0, 5, 10, 15, 20]);
    expect(axisTicks(17.5).at(-1)).toBe(25);
    expect(axisTicks(0.6126)).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
    for (let value = 0.01; value < 80; value *= 1.07) {
      const ticks = axisTicks(value);
      expect(ticks.at(-1)!).toBeGreaterThanOrEqual(value * 1.15 - 1e-9);
      expect(ticks.length).toBeLessThanOrEqual(6);
    }
  });

  it("marks times after midnight", () => {
    const late = nextDay({ crs_dep: "21:23", crs_arr: "23:39", dep_delay: 97, arr_delay: 113 });
    expect(late).toEqual({ crs_dep: false, crs_arr: false, actual_dep: false, actual_arr: true });
    expect(nextDay({ crs_dep: "22:41", crs_arr: "23:53", dep_delay: 121, arr_delay: 118 })).toMatchObject({ actual_dep: true, actual_arr: true });
    expect(nextDay({ crs_dep: "23:00", crs_arr: "05:10", dep_delay: 0, arr_delay: -5 })).toMatchObject({ crs_arr: true, actual_arr: true });
    // A short flight west lands at an earlier clock time on the same day.
    expect(nextDay({ crs_dep: "10:30", crs_arr: "10:20", dep_delay: 0, arr_delay: 0 })).toMatchObject({ crs_arr: false, actual_arr: false });
  });

  it("says how late the inbound plane was, never a negative number of minutes late", () => {
    expect(blamedWords({ late_aircraft_delay: 40 }, { arr_delay: 40 })).toBe("Blamed 40 min, plane was 40 min late");
    expect(blamedWords({ late_aircraft_delay: 0 }, { arr_delay: -4 })).toBe("Blamed 0 min, plane was 4 min early");
    expect(blamedWords({ late_aircraft_delay: 0 }, { arr_delay: 0 })).toBe("Blamed 0 min, plane was on time");
    expect(blamedWords({ late_aircraft_delay: 0 }, undefined)).toBe("First flight of the day");
  });

  it("tags operators without their own brand, and finds retired codes on any leg", () => {
    expect(["QX", "OO", "PT", "DL", "G4", "AS", "HA"].filter(isRegional)).toEqual(["QX", "OO", "PT"]);
    const airport = { airport_id: 1, iata: "NEW", aliases: "OLD", name: "", municipality: "Town", region: "US-FL", lat: 0, lon: 0 };
    expect(oldCodes([{ origin: "AAA", dest: "BBB" }, { origin: "BBB", dest: "OLD" }], [airport])).toEqual([{ code: "OLD", now: "NEW", city: "Town" }]);
    expect(oldCodes([{ origin: "AAA", dest: "NEW" }], [airport, { ...airport, iata: "AAA", aliases: "" }])).toEqual([]);
  });
});

describe("which example aircraft day to open", () => {
  const day = (id: string, ...stops: string[]) => ({ id, legs: stops.slice(1).map((dest, i) => ({ origin: stops[i]!, dest })) }) as unknown as Parameters<typeof openingChain>[0][number] & { id: string };
  const chains = [day("a", "IND", "PGD", "IND"), day("b", "ATL", "PBI", "ATL"), day("c", "MCO", "ATL")];
  const city = cityFinder([["IND", "", "Indianapolis"], ["DJT", "PBI", "West Palm Beach"]].map(([iata, aliases, municipality]) => ({ airport_id: 1, iata: iata!, aliases: aliases!, name: "", municipality: municipality!, region: "", lat: 0, lon: 0 })));
  const at = (code: string, name: string) => ({ codes: [code], label: `${name} (${code})` });

  it("prefers a day that visits the starting airport, then the destination, then the first", () => {
    const open = (origin: string[], dest: string[]) => openingChain(chains, origin, dest).id;
    expect([open(["MCO"], ["IND"]), open(["ORD"], ["MCO"]), open(["ORD"], ["AUS"]), open([], [])]).toEqual(["c", "c", "a", "a"]);
    expect(open(["DJT", "PBI"], [])).toBe("b"); // under the code it had then
  });
  it("says when the example comes from another airport", () => {
    expect(chainNote(chains, chains[0]!, [], city)).toBe("");
    expect(chainNote(chains, chains[1]!, [at("ATL", "Atlanta"), at("ORD", "Chicago")], city)).toBe("This aircraft stopped at Atlanta (ATL) that day.");
    expect(chainNote(chains, chains[0]!, [at("ORD", "Chicago"), at("AUS", "Austin")], city)).toBe(
      "None of our 3 example days visits Chicago (ORD) or Austin (AUS). This example shows an aircraft that started in Indianapolis (IND).");
    expect(chainNote(chains, chains[0]!, [at("ATL", "Atlanta")], city)).toMatch(/^This example day does not visit Atlanta/);
  });
  it("names cities by old codes too, and writes 12-hour times", () => {
    expect([city("PBI"), city("DJT"), city("XYZ")]).toEqual(["West Palm Beach", "West Palm Beach", "XYZ"]);
    expect(["00:05", "09:17", "12:00", "21:23"].map(clockLabel)).toEqual(["12:05 AM", "9:17 AM", "12:00 PM", "9:23 PM"]);
  });
});

describe("ranking helpers", () => {
  it("fits the axis to the rates shown", () => {
    expect(rateBounds([0.155, 0.24])).toEqual([15, 25]);
    expect(rateBounds([0.2, 0.2])).toEqual([20, 25]);
  });
  it("compares an airline with itself", () => {
    expect(pointsHere(0.155, 0.217)).toBe("6.2 points better here");
    expect(pointsHere(0.227, 0.217)).toBe("1.0 point worse here");
    expect(pointsHere(0.21704, 0.217)).toBe("same as nationwide");
    const row = (here: number) => ({ name: "United", here, nationwide: 0.2 });
    expect(hereInWords([row(0.1)])).toBe("United is late less often here than across the country.");
    expect(hereInWords([row(0.1), row(0.15)])).toMatch(/^Both airlines are late less/);
    expect(hereInWords([row(0.3), row(0.3), row(0.3)])).toMatch(/^All 3 airlines are late more/);
    expect(hereInWords([row(0.1), row(0.3), row(0.3)])).toMatch(/^1 of 3 airlines is late less/);
    expect(longDate("2026-05-01")).toBe("May 1, 2026");
  });
});

const COUNTS = { n: 3870, completed_n: 3681, delayed_15_n: 601, severe_3hr_cancel_n: 241, cancelled_n: 183, diverted_n: 6, diverted_3hr_n: 0, diverted_unreached_n: 0 };
const CAUSES = { cause_minutes: 1000, carrier_share: 0.153, late_aircraft_share: 0.186, nas_share: 0.641, weather_share: 0.02, security_share: 0 };
const text = (change: Partial<SummaryInput> = {}) => summarize({ where: "from Indianapolis to Newark", counts: COUNTS, causes: CAUSES, usual: 0.226, ...change });

describe("plain odds", () => {
  it("turns rates into easy odds, with a rounded percentage beside them", () => {
    expect([0, 0.0004, 0.001, 0.0158, 0.0473, 0.163, 0.25, 0.285, 0.425, 0.448, 0.5, 0.9, 0.98].map(oneIn)).toEqual([
      "none", "fewer than 1 in 1,000", "about 1 in 1,000", "about 1 in 60", "about 1 in 20", "about 1 in 6", "about 1 in 4",
      "about 3 in 10", "about 4 in 10", "about 4 in 10", "about 5 in 10", "about 9 in 10", "nearly all",
    ]);
    expect([0.0042, 0.018, 0.0949, 0.42, 0.448].map(roughly)).toEqual(["roughly 0.4%", "roughly 1.8%", "roughly 9.5%", "roughly 42%", "roughly 45%"]);
  });
  it("never says 0 in 10 or 10 in 10, and stays close to the real rate, from 0.1% to 99%", () => {
    for (let rate = 0.001; rate <= 0.99; rate += 0.0007) {
      const words = oneIn(rate);
      expect(words).not.toMatch(/\b0 in|10 in 10/);
      const [, part, whole] = /(\d+) in ([\d,]+)/.exec(words) ?? [null, "1", "1"];
      const said = Number(part) / Number(whole!.replace(",", ""));
      expect(Math.abs(said - rate) / rate, `${rate}`).toBeLessThan(0.18);
    }
  });
});

describe("the takeaway above the boxes", () => {
  it("is two short sentences, and leaves every exact figure to the boxes", () => {
    expect(text()).toBe("About 1 in 6 flights land late, less often than the typical U.S. flight. Biggest reported cause: the air traffic system.");
    expect(text({ causes: { ...CAUSES, nas_share: 0.1, carrier_share: 0.7 } })).toContain("Biggest reported cause: the airline itself.");
    expect(text()).not.toMatch(/%|3,870|601/);
  });
  it("compares with the typical flight, and calls a small difference the same", () => {
    const at = (late: number) => text({ counts: { ...COUNTS, completed_n: 1000, delayed_15_n: late } });
    expect([at(300), at(235), at(100), at(0)].map((words) => words.split(".")[0])).toEqual([
      "About 3 in 10 flights land late, more often than the typical U", "About 1 in 4 flights land late, about the same as the typical U",
      "About 1 in 10 flights land late, less often than the typical U", "No flights landed late, less often than the typical U",
    ]);
  });
  it("draws no conclusion under 30 completed flights", () => {
    expect(text({ counts: { ...COUNTS, n: 31, completed_n: 29, delayed_15_n: 2 } })).toBe("Too few flights are on record from Indianapolis to Newark to say what usually happens.");
  });
});
