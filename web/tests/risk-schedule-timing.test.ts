import { describe, expect, it } from "vitest";
import { carrierFor, carriersOn, sameEnds } from "../src/app/trip";
import { readUrl } from "../src/app/urlState";
import type { HeatCell, Hub, RiskBreakdown, RouteFile } from "../src/exports/types";
import { scoreTrip, type Trip } from "../src/model/risk";
import { LATE_COLORS, LATE_TEXT } from "../src/lib/colors";
import { chance, oddsInWords, pointsFor, pointsInWords, SWITCHES } from "../src/views/riskPoints";
import { looksOff, minuteRange, spanFrom, yearToYear } from "../src/views/scheduleData";
import { extremes, idleHours, splitWindows } from "../src/views/timingData";
import fixture from "./fixtures/risk.json";

const breakdown = fixture as unknown as RiskBreakdown;
const cases = fixture.cases as { name: string; trip: Trip; expected: Record<string, number> }[];
const none = new Set<string>();

describe("risk switches", () => {
  it.each(cases)("all on gives scoreTrip's own chance: $name", ({ trip }) => {
    for (const target of ["is_delay_15", "is_severe_3hr_or_cancel"] as const) {
      const { probability, factors } = scoreTrip(breakdown, target, trip);
      expect(chance(breakdown.targets[target].intercept, factors, none)).toBeCloseTo(probability, 12);
    }
  });

  it("switching one off equals scoring a trip whose choice the model has never seen (0.0)", () => {
    const { trip } = cases[0]!;
    const { intercept } = breakdown.targets.is_delay_15;
    const { factors, probability } = scoreTrip(breakdown, "is_delay_15", trip);
    const unseen = { departure_hour: { hour: -1 }, month: { month: -1 }, carrier: { carrier: "?" }, day_of_week: { weekday: -1 } };
    for (const feature of SWITCHES) {
      const without = scoreTrip(breakdown, "is_delay_15", { ...trip, ...unseen[feature] }).probability;
      expect(chance(intercept, factors, new Set([feature]))).toBeCloseTo(without, 12);
      expect(pointsFor(intercept, factors, none, feature)).toBeCloseTo((probability - without) * 100, 10);
    }
  });

  it("points depend on the other switches, do not add up, and stay the same when their own switch flips", () => {
    const factors = [["month", 0.8], ["departure_hour", 0.6]].map(([feature, logOdds]) => ({ feature: String(feature), value: "", logOdds: Number(logOdds), listed: true }));
    const off = new Set(["departure_hour"]);
    const [month, hour] = [pointsFor(-1.3, factors, none, "month"), pointsFor(-1.3, factors, none, "departure_hour")];
    expect(pointsFor(-1.3, factors, off, "month")).toBeLessThan(month);
    expect(pointsFor(-1.3, factors, off, "departure_hour")).toBeCloseTo(hour, 12);
    const both = (chance(-1.3, factors, none) - chance(-1.3, factors, new Set(["month", "departure_hour"]))) * 100;
    expect(Math.abs(month + hour - both)).toBeGreaterThan(1);
    expect([...off]).toEqual(["departure_hour"]); // the caller's set is left alone
  });

  it("puts points and odds in words", () => {
    expect([12.4, -1.2, 0.3, -0.49].map(pointsInWords)).toEqual(["about 12 points higher", "about 1 point lower", "under 1 point either way", "under 1 point either way"]);
    expect([Math.log(1.13), Math.log(0.81), 0.001].map(oddsInWords)).toEqual(["raises the odds (×1.13)", "lowers the odds (×0.81)", "leaves the odds unchanged (×1.00)"]);
  });
});

describe("airlines per route", () => {
  const route = { carriers: { columns: ["dest_id", "carrier", "n"], rows: [[1, "UA", 50], [1, "NK", 9], [2, "DL", 400], [1, "AA", 80], [2, "UA", 60]] } } as unknown as RouteFile;
  it("lists only airlines that fly the route, busiest first", () => {
    expect(carriersOn(route, 1).map((row) => row.carrier)).toEqual(["AA", "UA", "NK"]);
    expect(carriersOn(route, null)).toEqual([{ carrier: "DL", n: 400 }, { carrier: "UA", n: 110 }, { carrier: "AA", n: 80 }, { carrier: "NK", n: 9 }]);
  });
  it("falls back to the busiest airline and names the one that does not fly there", () => {
    expect(carrierFor(route, 1, "NK")).toEqual({ carrier: "NK", missing: null });
    expect(carrierFor(route, 1, "DL")).toEqual({ carrier: "AA", missing: "DL" });
    expect(carrierFor(route, 1, null)).toEqual({ carrier: "AA", missing: null });
    expect(carrierFor(route, 9, "DL")).toEqual({ carrier: null, missing: "DL" });
  });
  it("spots a link whose two ends are one airport, old codes included", () => {
    const hub = { iata: "DJT", aliases: ["PBI"] } as unknown as Hub;
    expect(["?dest=DJT", "?dest=pbi", "?dest=ORD", ""].map((search) => sameEnds(hub, readUrl(search)))).toEqual([true, true, false, false]);
  });
});

describe("timing helpers", () => {
  it("cell text reads at 4.5:1 or better on every color step", () => {
    const light = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    const ratios = LATE_COLORS.map((color, i) => { const [a, b] = [light(color), light(LATE_TEXT[i]!)].sort((x, y) => y - x); return (a! + 0.05) / (b! + 0.05); });
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5);
    expect([LATE_COLORS[2], LATE_TEXT[2]]).toEqual(["#de7059", "#1a1446"]); // white would only reach 3.2 on 18–24%
  });
  const cell = (n: number, rate: number | null) => ({ cell: { n, low_sample: n < 30, delay_15_rate: rate } as HeatCell });
  it("keeps cells under 30 flights out of lowest and highest", () => {
    const found = extremes([cell(29, 0), cell(30, 0.1), cell(90, 0.3), cell(12, 0.9), cell(40, 0.1)], "delay_15_rate");
    expect(found).toMatchObject({ solid: 3, lowest: { item: { cell: { n: 30 } }, ties: 1 }, highest: { item: { cell: { n: 90 } }, ties: 0 } });
  });
  it("names no lowest or highest when there is nothing to compare", () => {
    expect(extremes([cell(29, 0), cell(3, 1)], "delay_15_rate")).toEqual({ solid: 0 });
    expect(extremes([cell(31, 0.2), cell(3, 1)], "delay_15_rate")).toEqual({ solid: 1 });
    expect(extremes([cell(31, 0), cell(300, 0)], "delay_15_rate")).toEqual({ solid: 2 });
    expect(extremes([], "delay_15_rate")).toEqual({ solid: 0 });
  });
  it("names the windows and hours without flights", () => {
    const { shown, idle } = splitWindows(new Set(["midday", "early_morning"]));
    expect([shown, idle].map((list) => list.map((item) => item.hours))).toEqual([["5–9 AM", "9 AM–3 PM"], ["3–9 PM", "9 PM–5 AM"]]);
    const all = Array.from({ length: 24 }, (_, hour) => hour);
    expect(idleHours(new Set(all))).toEqual([]);
    expect(idleHours(new Set(all.filter((hour) => hour < 2 || hour > 4)))).toEqual(["2 AM–5 AM"]);
    expect(idleHours(new Set(all.filter((hour) => ![5, 23, 0].includes(hour))))).toEqual(["5 AM–6 AM", "11 PM–1 AM"]);
  });
});

describe("schedule helpers", () => {
  it("keeps 0 and every marker inside the axis", () => {
    expect(minuteRange([[0, 10.8], [-1.2, 1.7], null])).toEqual([-1.7, 11.3]);
    expect(minuteRange([[3, 4]])).toEqual([-0.5, 4.5]);
    expect(spanFrom(-1.2, null)).toBeNull();
  });
  it("shows both years beside the change calculated before rounding", () => {
    expect(yearToYear(122.4, 122.2, -0.1)).toBe("122.4 → 122.2 min (−0.1)");
    expect(yearToYear(159.8, 157.4, null)).toBe("159.8 → 157.4 min");
    expect([looksOff(122.4, 122.2, -0.1), looksOff(125.2, 127.6, 2.4), looksOff(155.3, 166, 10.8), looksOff(1, 2, null)]).toEqual([true, false, true, false]);
  });
});
