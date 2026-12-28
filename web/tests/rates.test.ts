import { describe, expect, it } from "vitest";
import type { Counts } from "../src/exports/types";
import { cancelRate, combineCauses, lateRate, sumCounts, threeHourLateCount, threeHourLateRate } from "../src/lib/rates";

// 1,000 scheduled: 60 canceled, 40 diverted, 900 completed, 27 of those 3+ hours late.
const counts: Counts = {
  n: 1000, completed_n: 900, delayed_15_n: 180, severe_3hr_cancel_n: 87, cancelled_n: 60,
  diverted_n: 40, diverted_3hr_n: 30, diverted_unreached_n: 5,
};

describe("3+ hours late", () => {
  it("is built from raw counts over completed flights", () => {
    expect(threeHourLateCount(counts)).toBe(27);
    expect(threeHourLateRate(counts)).toBe(27 / 900);
  });

  it("differs from subtracting the two exported rates, whose denominators differ", () => {
    const severeOrCanceledRate = 87 / (1000 - 40); // leaves out diverted flights
    const canceledRate = 60 / 1000; // counts every scheduled flight
    expect(threeHourLateRate(counts)).not.toBeCloseTo(severeOrCanceledRate - canceledRate, 3);
  });

  it("matches the national figure: 235,030 of 13,993,720", () => {
    const national = { severe_3hr_cancel_n: 481146, cancelled_n: 246116, completed_n: 13993720 };
    expect(threeHourLateCount(national)).toBe(235030);
    expect(threeHourLateRate(national)).toBeCloseTo(0.016795, 6);
  });
});

describe("combining rows", () => {
  it("adds every count, low-sample rows included", () => {
    const small: Counts = { ...counts, n: 3, completed_n: 2, delayed_15_n: 1, severe_3hr_cancel_n: 1, cancelled_n: 1, diverted_n: 0, diverted_3hr_n: 0, diverted_unreached_n: 0 };
    const total = sumCounts([counts, small]);
    expect(total).toMatchObject({ n: 1003, completed_n: 902, severe_3hr_cancel_n: 88, cancelled_n: 61 });
    expect(lateRate(total)).toBe(181 / 902);
    expect(cancelRate(total)).toBe(61 / 1003);
  });

  it("returns null, not NaN, when nothing flew", () => {
    const none = sumCounts([]);
    expect([lateRate(none), cancelRate(none), threeHourLateRate(none)]).toEqual([null, null, null]);
  });

  it("weighs cause shares by delay minutes and skips rows without any", () => {
    const zero = { carrier_share: 0, late_aircraft_share: 0, nas_share: 0, weather_share: 0, security_share: 0 };
    const mixed = combineCauses([
      { ...zero, cause_minutes: 300, carrier_share: 1 },
      { ...zero, cause_minutes: 100, nas_share: 1 },
      { cause_minutes: 0, carrier_share: null, late_aircraft_share: null, nas_share: null, weather_share: null, security_share: null },
    ]);
    expect(mixed).toMatchObject({ cause_minutes: 400, carrier_share: 0.75, nas_share: 0.25 });
  });
});
