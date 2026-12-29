import { describe, expect, it } from "vitest";
import { drawsLine } from "../src/views/map/lines";

const ORD = { lat: 41.98, lon: -87.9, region: "US-IL" }, IND = { lat: 39.72, lon: -86.29, region: "US-IN" }, MCO = { lat: 28.43, lon: -81.31, region: "US-FL" };
const ANC = { lat: 61.17, lon: -150, region: "US-AK" }, HNL = { lat: 21.32, lon: -157.93, region: "US-HI" };
const SJU = { lat: 18.44, lon: -66, region: "PR-U-A" }, STT = { lat: 18.34, lon: -64.97, region: "VI-U-A" };

describe("which routes get a line on the map", () => {
  it("draws every route from San Juan and Honolulu", () => {
    for (const to of [ORD, MCO, STT]) expect(drawsLine(SJU, to, "SJU")).toBe(true);
    for (const to of [ORD, ANC, SJU]) expect(drawsLine(HNL, to, "HNL")).toBe(true);
  });

  it("draws none into a box from anywhere else, or on the national map", () => {
    for (const [from, start] of [[ORD, "ORD"], [IND, "IND"], [MCO, "MCO"], [ORD, undefined]] as const) {
      for (const to of [ANC, HNL, SJU, STT]) expect(drawsLine(from, to, start), `${start} to ${to.region}`).toBe(false);
    }
    // The national map lists San Juan's and Honolulu's routes too, but is about neither.
    for (const from of [SJU, HNL]) expect(drawsLine(from, ORD)).toBe(false);
    expect(drawsLine(ORD, IND, "ORD")).toBe(true);
    expect(drawsLine(ORD, MCO)).toBe(true);
  });
});
