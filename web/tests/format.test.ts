import { describe, expect, it } from "vitest";
import { lateTier } from "../src/lib/colors";
import { count, minutes, percent, points, signedMinutes } from "../src/lib/format";
import { hourLabel, shortMonth, windowForHour } from "../src/lib/time";

describe("formatting", () => {
  it("formats counts, rates, points and minutes", () => {
    expect(count(14281621)).toBe("14,281,621");
    expect(percent(0.2249)).toBe("22.5%");
    expect(points(0.0411)).toBe("+4.1");
    expect(points(-0.0529)).toBe("−5.3");
    expect(minutes(-8)).toBe("−8");
    expect(signedMinutes(10.8)).toBe("+10.8");
  });

  it("never shows a sign on zero", () => {
    expect(points(-0.0001)).toBe("0.0");
    expect(signedMinutes(-0.02)).toBe("0.0");
  });

  it("never prints NaN, null or Infinity", () => {
    for (const bad of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      for (const format of [count, percent, points, minutes, signedMinutes]) expect(format(bad)).toBe("n/a");
    }
  });

  it("names hours and months", () => {
    expect([0, 11, 12, 18, 24].map(hourLabel)).toEqual(["12 AM", "11 AM", "12 PM", "6 PM", "12 AM"]);
    expect(shortMonth("2026-10")).toBe("Oct 2026");
  });

  it("puts hours in the export's windows", () => {
    expect([4, 5, 8, 9, 14, 15, 20, 21, 0].map(windowForHour)).toEqual([
      "late_night", "early_morning", "early_morning", "midday", "midday",
      "afternoon_evening", "afternoon_evening", "late_night", "late_night",
    ]);
  });

  it("puts a rate on a color step's lower edge into that step", () => {
    expect([0, 0.1199, 0.12, 0.18, 0.24, 0.32, 1].map(lateTier)).toEqual([0, 0, 1, 2, 3, 4, 4]);
  });
});
