import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { records } from "../src/exports/table";
import type { ModelFile, RiskBreakdown, RiskTarget } from "../src/exports/types";
import { scoreTrip, type Trip } from "../src/model/risk";
import fixture from "./fixtures/risk.json";

const breakdown = fixture as unknown as RiskBreakdown;
const cases = fixture.cases as { name: string; trip: Trip; expected: Record<RiskTarget, number> }[];
const targets: RiskTarget[] = ["is_delay_15", "is_severe_3hr_or_cancel"];

describe("scoreTrip", () => {
  it.each(cases)("matches probabilities computed separately in Python: $name", ({ trip, expected }) => {
    for (const target of targets) {
      const { probability, factors } = scoreTrip(breakdown, target, trip);
      expect(probability).toBeCloseTo(expected[target], 12);
      const unlisted = factors.filter((factor) => !factor.listed).map((factor) => factor.feature);
      expect(unlisted).toEqual(trip.destId === 99999 ? ["dest_airport_id"] : []);
    }
  });

  it("treats an unlisted destination as average: exactly 0.0, and marked", () => {
    const trip = { ...cases[0]!.trip, destId: 99999 };
    const dest = scoreTrip(breakdown, "is_delay_15", trip).factors.find((f) => f.feature === "dest_airport_id")!;
    expect(dest).toMatchObject({ logOdds: 0, listed: false });
  });

  it("counts a choice nobody made as average: exactly 0.0, for each of the four", () => {
    const { trip } = cases[0]!;
    for (const [feature, key] of [["carrier", "carrier"], ["month", "month"], ["day_of_week", "weekday"], ["departure_hour", "hour"]] as const) {
      const { factors } = scoreTrip(breakdown, "is_delay_15", { ...trip, [key]: null });
      expect(factors.find((item) => item.feature === feature)).toEqual({ feature, value: null, logOdds: 0, listed: true });
      const others = scoreTrip(breakdown, "is_delay_15", trip).factors.filter((item) => item.feature !== feature);
      expect(factors.filter((item) => item.feature !== feature)).toEqual(others);
    }
  });

  const real = new URL("../../data/exports/model_eval.json", import.meta.url);
  it.skipIf(!existsSync(real))("agrees with the real export for every listed category (local only)", () => {
    const risk = (JSON.parse(readFileSync(real, "utf8")) as ModelFile).risk_breakdown;
    const field: Record<string, keyof Trip> = {
      carrier: "carrier", origin_airport_id: "originId", dest_airport_id: "destId",
      month: "month", day_of_week: "weekday", departure_hour: "hour",
    };
    const rows = records(risk.contributions);
    expect(rows.length).toBeGreaterThan(800);
    for (const row of rows) {
      const scale = risk.targets[row.target];
      const trip: Trip = { carrier: "?", originId: -1, destId: -1, month: -1, weekday: -1, hour: -1, distance: scale.distance_mean };
      const key = field[row.feature]!;
      const one = { ...trip, [key]: key === "carrier" ? String(row.value) : Number(row.value) };
      const expected = 1 / (1 + Math.exp(-(scale.intercept + row.log_odds)));
      expect(scoreTrip(risk, row.target, one).probability).toBeCloseTo(expected, 12);
    }
  });
});
