import { describe, expect, it } from "vitest";
import { carrierOn, carriersOn, sameEnds } from "../src/app/trip";
import { readUrl } from "../src/app/urlState";
import type { HeatCell, Hub, RiskBreakdown, RouteFile } from "../src/exports/types";
import { scoreTrip, type Trip } from "../src/model/risk";
import { fade, LATE_BREAKS, LATE_COLORS, LATE_LABELS, LATE_TEXT } from "../src/lib/colors";
import { brokePattern, chance, oddsInWords, pointsFor, pointsInWords, SWITCHES, trustInWords } from "../src/views/riskPoints";
import { looksOff, minuteRange, paddingAnswer, spanFrom, yearToYear, type ScheduleRow } from "../src/views/scheduleData";
import { basisOf, canceledIn, extremes, idleHours, isThin, splitWindows } from "../src/views/timingData";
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
  it("uses the airline asked for, and otherwise an average one, never the busiest", () => {
    expect([carrierOn(route, 1, "NK"), carrierOn(route, 1, "DL"), carrierOn(route, 1, null), carrierOn(route, 9, "DL")]).toEqual(["NK", null, null, null]);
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
    expect([LATE_COLORS, LATE_TEXT, LATE_LABELS].map((list) => list.length)).toEqual([9, 9, 9]);
    // Faded cells always use the dark ink, and none keeps a strong color.
    for (const faded of LATE_COLORS.map(fade)) {
      expect(faded).toMatch(/^#[0-9a-f]{6}$/);
      expect((light(faded) + 0.05) / (light("#1a1446") + 0.05), faded).toBeGreaterThanOrEqual(4.5);
      const parts = [1, 3, 5].map((i) => parseInt(faded.slice(i, i + 2), 16));
      expect(Math.max(...parts) - Math.min(...parts), faded).toBeLessThan(30);
    }
    expect(LATE_BREAKS.filter((limit) => limit >= 0.32)).toHaveLength(3); // rates above 32% still differ from each other
    const lights = LATE_COLORS.map(light);
    expect([...lights].sort((a, b) => b - a)).toEqual(lights); // every step is darker than the one before
  });
  const cell = (n: number, rate: number | null) => ({ cell: { n, completed_n: n, low_sample: n < 30, delay_15_rate: rate, cancel_rate: 0 } as HeatCell });
  it("counts each measure over its own flights", () => {
    const busy = { n: 200, completed_n: 190, cancel_rate: 0.035 }; // 7 canceled, 3 diverted
    expect(canceledIn(busy)).toBe(7);
    expect(basisOf(busy, "delay_15_rate")).toEqual({ n: 190, of: "completed flights" });
    expect(basisOf(busy, "severe_3hr_cancel_rate")).toEqual({ n: 197, of: "flights, diverted ones left out" });
    expect(basisOf(busy, "cancel_rate")).toEqual({ n: 200, of: "scheduled flights" });
  });
  it("names a best or worst slot from 100+ flights when two slots have that many", () => {
    const found = extremes([cell(40, 0.01), cell(99, 0.9), cell(100, 0.2), cell(300, 0.3)], "delay_15_rate");
    expect(found).toMatchObject({ rough: false, lowest: { item: { cell: { n: 100 } } }, highest: { item: { cell: { n: 300 } } } });
    // The 100 flights are those the rate is based on: 120 scheduled with 95 completed is not enough.
    const short = { cell: { ...cell(120, 0.01).cell, completed_n: 95 } };
    expect(extremes([short, cell(100, 0.2), cell(300, 0.3)], "delay_15_rate")).toMatchObject({ rough: false, lowest: { item: { cell: { n: 100 } } } });
  });
  it("fades cells with 30 to 99 flights behind the rate shown, the ones Lowest and Highest leave out", () => {
    expect([29, 30, 99, 100, 300].map((n) => isThin(cell(n, 0.2).cell, "delay_15_rate"))).toEqual([false, true, true, false, false]);
    expect(isThin(cell(50, null).cell, "delay_15_rate")).toBe(false);
    const short = { ...cell(120, 0.2).cell, completed_n: 95 };
    expect([isThin(short, "delay_15_rate"), isThin({ ...short, cancel_rate: 0.2 }, "cancel_rate")]).toEqual([true, false]);
  });
  it("falls back to slots with 30+ flights, marked as rough, and never to smaller ones", () => {
    const found = extremes([cell(29, 0), cell(30, 0.1), cell(90, 0.3), cell(12, 0.9), cell(40, 0.1)], "delay_15_rate");
    expect(found).toMatchObject({ solid: 3, rough: true, lowest: { item: { cell: { n: 30 } }, ties: 1 }, highest: { item: { cell: { n: 90 } }, ties: 0 } });
  });
  it("names no lowest or highest when there is nothing to compare", () => {
    expect(extremes([cell(29, 0), cell(3, 1)], "delay_15_rate")).toEqual({ solid: 0, rough: true });
    expect(extremes([cell(31, 0.2), cell(3, 1)], "delay_15_rate")).toEqual({ solid: 1, rough: true });
    expect(extremes([cell(31, 0), cell(300, 0)], "delay_15_rate")).toEqual({ solid: 2, rough: true });
    expect(extremes([], "delay_15_rate")).toEqual({ solid: 0, rough: true });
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

describe("where 2026 broke the 2025 pattern", () => {
  const row = (guess: number, real: number, bin = 1) => ({ bin, mean_predicted_rate: guess, observed_rate: real });
  it("needs a miss of a fifth of the prediction and 0.3 points", () => {
    expect(brokePattern(row(0.02, 0.018))).toBe(false); // Southwest, 3+ hours or canceled
    expect(brokePattern(row(0.223, 0.278))).toBe(true); // Southwest, 15+ minutes
    expect(brokePattern(row(0.031, 0.093))).toBe(true);
    expect(brokePattern(row(0.01, 0.0125))).toBe(false); // a quarter off, but only 0.25 points
  });
  it("says in one sentence how far to trust it", () => {
    const even = [row(0.1, 0.11, 1), row(0.4, 0.42, 3), row(0.2, 0.18, 2)];
    expect(trustInWords(even, "late")).toBe("Mostly: flights it called riskier really were late more often, and each group landed within 2 points of its prediction.");
    expect(trustInWords([row(0.1, 0.11, 1), row(0.2, 0.3, 2)], "late")).toMatch(/within 10 points of its prediction, though it guessed too low for the riskiest flights \(20\.0% predicted, 30\.0% happened\)\.$/);
    expect(trustInWords([row(0.1, 0.3, 1), row(0.2, 0.21, 2)], "late")).toMatch(/^Only partly: flights it called riskier were not always late more often/);
    expect(trustInWords([], "late")).toBe("");
  });
});

describe("the direct answer in Schedule check", () => {
  const line = (name: string, sched: number, actual: number): ScheduleRow => ({ name, sched: [0, sched], actual: [-5, actual - 5] });
  const rows = [line("American", 3.7, 0.8), line("Delta", 1, 0.9), { name: "Spirit", sched: null, actual: null }];
  it("counts airlines and quotes the largest one from the rows given", () => {
    expect(paddingAnswer(rows, "airlines", true)).toBe(
      "Some did. On the same routes and months, 1 of 2 airlines added at least a minute more than its flights needed. American added 3.7 minutes to its schedule, while its flights took only 0.8 minutes longer.");
    expect(paddingAnswer(rows, "airlines", false)).toMatch(/^Some did\. Over all flights, 1 of 2/);
    expect(paddingAnswer(rows.slice(1), "airlines", true)).toBe("No. On the same routes and months, no airline added a full minute more than its flights needed.");
    expect(paddingAnswer([rows[0]!, line("United", 2, 0)], "airlines", false)).toMatch(/^Yes\. Over all flights, all 2 airlines added .* American added/);
    expect(paddingAnswer([rows[2]!], "airlines", false)).toBe("");
  });
  it("answers for the route that was searched", () => {
    const answer = (sched: number, actual: number) => { const mine = line("ORD–AUS", sched, actual); return paddingAnswer([line("ORD–DCA", 6, 1), mine], "routes", false, mine); };
    expect(answer(4, 1)).toBe("Yes. Airlines on ORD–AUS added 4.0 minutes to their schedule, while their flights took only 1.0 minute longer.");
    expect(answer(2.9, 2.7)).toMatch(/^Barely\. .*only 2\.7 minutes longer\.$/);
    expect(answer(-2, 0)).toBe("No. Airlines on ORD–AUS cut 2.0 minutes from their schedule, while their flights took no longer.");
    expect(answer(0, -3)).toBe("No. Airlines on ORD–AUS left their schedule unchanged, while their flights took 3.0 minutes less.");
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
