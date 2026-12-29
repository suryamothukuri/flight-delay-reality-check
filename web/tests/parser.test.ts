import { describe, expect, it } from "vitest";
import type { AirportLabel } from "../src/exports/types";
import { createLocalParser } from "../src/query/localParser";
import { buildPlaceIndex } from "../src/query/places";

const airport = (iata: string, municipality: string, region: string, aliases = ""): AirportLabel => ({
  airport_id: 1, iata, aliases, name: `${municipality} Airport`, municipality, region: `US-${region}`, lat: 0, lon: 0,
});
const labels = [
  airport("ORD", "Chicago", "IL"), airport("MDW", "Chicago", "IL"), airport("AUS", "Austin", "TX"),
  airport("SAT", "San Antonio", "TX"), airport("DJT", "West Palm Beach", "FL", "PBI"),
  airport("LGA", "New York", "NY"), airport("JFK", "New York", "NY"), airport("PDX", "Portland", "OR"),
  airport("PWM", "Portland", "ME"), airport("DAY", "Dayton", "OH"), airport("HNL", "Honolulu, Oahu", "HI"),
  airport("RDU", "Raleigh/Durham", "NC"), airport("STL", "St Louis", "MO"), airport("IND", "Indianapolis", "IN"),
  airport("SEA", "Seattle", "WA"), airport("ANC", "Anchorage", "AK"), airport("JAN", "Jackson", "MS"),
  airport("SUN", "Hailey", "ID"), airport("DEC", "Decatur", "IL"), airport("ACT", "Waco", "TX"),
  { ...airport("GUM", "Hagåtña", ""), region: "GU-U-A" },
  airport("BOS", "Boston", "MA"), airport("DEN", "Denver", "CO"), airport("DCA", "Washington", "DC"), airport("IAD", "Washington", "DC"),
];
const places = buildPlaceIndex(labels, ["ORD", "SEA", "LGA", "JFK", "AUS", "PDX", "MDW", "STL", "RDU", "HNL", "IND", "SAT"]);
const { parse } = createLocalParser(places);

describe("local parser", () => {
  it.each([
    "Chicago to Austin, Friday evening, July", // the hint in the search box
    "Chicago to Austin, Friday evening in July",
  ])("reads a full trip: %s", (text) => {
    expect(parse(text)).toEqual({
      origin: { iata: "ORD", alternatives: ["MDW"] },
      dest: { iata: "AUS", alternatives: [] },
      month: 7, weekday: 5, window: "afternoon_evening", hour: 18, hourIsRepresentative: true,
      carrier: null, unresolved: [],
    });
  });

  it.each([
    ["early morning", "early_morning", 6], ["morning", "early_morning", 7], ["late morning", "midday", 10],
    ["noon", "midday", 12], ["afternoon", "afternoon_evening", 16], ["evening", "afternoon_evening", 18],
    ["late night", "late_night", 22], ["red-eye", "late_night", 23],
  ])("maps %s to an exported window and an hour inside it", (words, window, hour) => {
    expect(parse(`ORD to AUS ${words}`)).toMatchObject({ window, hour, unresolved: [] });
  });

  it.each([
    ["7am", 7, "early_morning"], ["7 PM", 19, "afternoon_evening"], ["12:30 am", 0, "late_night"],
    ["12 pm", 12, "midday"], ["18:45", 18, "afternoon_evening"],
  ])("reads a typed time: %s", (time, hour, window) => {
    expect(parse(`ORD to AUS at ${time}`)).toMatchObject({ hour, window, hourIsRepresentative: false });
  });

  it("does not guess whether a bare 7 is morning or evening", () => {
    expect(parse("ORD to AUS at 7")).toMatchObject({ hour: null, window: null, unresolved: ["7"] });
  });

  it("knows Guam by its own name, its town and its code", () => {
    for (const text of ["Guam", "guam", "Hagåtña", "GUM"]) expect(parse(text), text).toMatchObject({ origin: { iata: "GUM" }, unresolved: [] });
    for (const text of ["Honolulu to Guam", "HNL to GUM", "hnl to gum"]) expect(parse(text), text).toMatchObject({ origin: { iata: "HNL" }, dest: { iata: "GUM" }, unresolved: [] });
    expect(places.byCode.get("GUM")?.municipality).toBe("Guam");
    expect(places.suggest("guam")[0]?.iata).toBe("GUM");
    expect(parse("chewing gum to go")).toMatchObject({ origin: null });
  });

  it("does not take 'may I' for the month", () => {
    expect(parse("may I fly ORD to AUS")).toMatchObject({ month: null, unresolved: [] });
    expect(parse("ORD to AUS in may").month).toBe(5);
  });

  it("resolves PBI to DJT and remembers the code typed", () => {
    expect(parse("PBI to ORD").origin).toEqual({ iata: "DJT", alternatives: [], viaAlias: "PBI" });
    expect(parse("ord to pbi").dest).toMatchObject({ iata: "DJT", viaAlias: "PBI" });
    expect(parse("Chicago to West Palm Beach").dest?.iata).toBe("DJT");
  });

  it("tells San Antonio, Dayton and Jackson from Saturday, day and January", () => {
    expect(parse("SAT to ORD Sat morning")).toMatchObject({ origin: { iata: "SAT" }, dest: { iata: "ORD" }, weekday: 6 });
    expect(parse("ORD to DAY on Sunday")).toMatchObject({ dest: { iata: "DAY" }, weekday: 7 });
    expect(parse("ORD to AUS Jan")).toMatchObject({ dest: { iata: "AUS" }, month: 1 });
  });

  it("accepts either order, codes alone, dashes and arrows", () => {
    for (const text of ["to Austin from Chicago", "ORD AUS", "ord-aus", "ORD → AUS", "O'Hare to Austin"]) {
      expect(parse(text)).toMatchObject({ origin: { iata: "ORD" }, dest: { iata: "AUS" }, unresolved: [] });
    }
    expect(parse("into Seattle")).toMatchObject({ origin: null, dest: { iata: "SEA" } });
  });

  it("reads split and punctuated city names, and a state after a city", () => {
    expect(parse("St. Louis to Raleigh")).toMatchObject({ origin: { iata: "STL" }, dest: { iata: "RDU" } });
    expect(parse("Honolulu to Portland, ME")).toMatchObject({ origin: { iata: "HNL" }, dest: { iata: "PWM", alternatives: [] } });
    expect(parse("Portland to Austin").origin).toEqual({ iata: "PDX", alternatives: ["PWM"] });
  });

  it("reads a city and its airport's name as one place", () => {
    const trip = (text: string) => { const { origin, dest, unresolved } = parse(text); return [origin?.iata, origin?.alternatives, dest?.iata, dest?.alternatives, unresolved]; };
    expect(trip("Chicago O'Hare to Austin")).toEqual(["ORD", [], "AUS", [], []]);
    expect(trip("Chicago Midway to Austin")).toEqual(["MDW", [], "AUS", [], []]);
    expect(trip("from Chicago O'Hare International Airport to New York (JFK)")).toEqual(["ORD", [], "JFK", [], []]);
    expect(trip("New York JFK to Boston")).toEqual(["JFK", [], "BOS", [], []]);
    expect(trip("New York LaGuardia to Boston Logan")).toEqual(["LGA", [], "BOS", [], []]);
    expect(trip("Washington Dulles to Denver")).toEqual(["IAD", [], "DEN", [], []]);
    expect(trip("JFK New York to Denver")).toEqual(["JFK", [], "DEN", [], []]);
    expect(trip("to Washington Reagan from Chicago airport ORD")).toEqual(["ORD", [], "DCA", [], []]);
    expect(trip("West Palm Beach PBI to Denver")).toEqual(["DJT", [], "DEN", [], []]);
  });

  it("keeps two places apart when a word like 'to' separates them, or when they differ", () => {
    expect(parse("Chicago Midway to Chicago O'Hare")).toMatchObject({ origin: { iata: "MDW" }, dest: { iata: "ORD" }, unresolved: [] });
    expect(parse("Chicago to O'Hare")).toMatchObject({ origin: { iata: "ORD", alternatives: ["MDW"] }, dest: { iata: "ORD" } });
    expect(parse("New York to JFK")).toMatchObject({ origin: { iata: "LGA" }, dest: { iata: "JFK" } });
    expect(parse("Chicago Denver")).toMatchObject({ origin: { iata: "ORD" }, dest: { iata: "DEN" } });
    expect(parse("ORD MDW")).toMatchObject({ origin: { iata: "ORD" }, dest: { iata: "MDW" } });
    expect(parse("Chicago Friday O'Hare")).toMatchObject({ origin: { iata: "ORD", alternatives: ["MDW"] }, dest: { iata: "ORD" } });
  });

  it("reads airlines by name or code without mistaking 'as' for Alaska", () => {
    expect(parse("ORD to SEA on Alaska Airlines").carrier).toBe("AS+HA");
    expect(parse("ORD to SEA on UA").carrier).toBe("UA");
    expect(parse("ORD to SEA as soon").carrier).toBeNull();
  });

  it("reports what it could not use", () => {
    expect(parse("Chicgo to Austin")).toMatchObject({ origin: null, dest: { iata: "AUS" }, unresolved: ["Chicgo"] });
    expect(parse("")).toMatchObject({ origin: null, dest: null, unresolved: [] });
  });
});

describe("words that are also airport codes", () => {
  const trip = (text: string) => { const { origin, dest, unresolved } = parse(text); return [origin?.iata, dest?.iata, unresolved]; };

  it.each([
    "Best day to fly from Denver to Seattle", "What's the best day to fly from Denver to Seattle?", "what’s the worst day to fly Denver to Seattle",
    "which day is best to fly from Denver to Seattle", "What day should I fly from Denver to Seattle", "worst time of the day to fly from Denver to Seattle",
    "when to fly from Denver to Seattle", "When should I fly to Seattle from Denver", "best DAY to fly from Denver to Seattle", "BEST DAY TO FLY FROM DENVER TO SEATTLE",
  ])("asks when, and never means Dayton: %s", (text) => {
    expect(trip(text)).toEqual(["DEN", "SEA", []]);
    expect(parse(text)).toMatchObject({ asksWhen: true, weekday: null, month: null, window: null });
  });

  it("reads a plain superlative without the Timing request", () => {
    expect(trip("Best Denver to Seattle flights")).toEqual(["DEN", "SEA", []]);
    expect(parse("Best Denver to Seattle flights").asksWhen).toBeUndefined();
  });

  it("still finds those airports in capitals, or right beside from/to", () => {
    for (const text of ["DAY to DEN", "DAY DEN", "day to den", "from day to denver", "DAY TO DENVER"]) expect(trip(text), text).toEqual(["DAY", "DEN", []]);
    expect(trip("Denver to day")).toEqual(["DEN", "DAY", []]);
    expect(trip("sun to den")).toEqual(["SUN", "DEN", []]);
    expect(trip("a day to visit from Denver").slice(0, 2)).toEqual(["DEN", undefined]);
    expect(trip("act from Denver")[0]).toBe("DEN");
    expect(trip("ACT to DEN")).toEqual(["ACT", "DEN", []]);
  });

  it("keeps common codes working in lower case", () => {
    expect(trip("den to sea")).toEqual(["DEN", "SEA", []]);
    expect(trip("den sea")).toEqual(["DEN", "SEA", []]);
    const more = createLocalParser(buildPlaceIndex([...labels, airport("EWR", "Newark", "NJ")], []));
    expect(more.parse("ind ewr friday")).toMatchObject({ origin: { iata: "IND" }, dest: { iata: "EWR" }, weekday: 5, unresolved: [] });
    expect(trip("ord to ind")).toEqual(["ORD", "IND", []]);
  });
});

describe("dates", () => {
  const on = (date: Date) => createLocalParser(places, () => date).parse;
  const tuesday = on(new Date(2026, 11, 29, 20)); // Tuesday, December 29, 2026

  it.each([
    ["next Friday", 1, 5], ["this Friday", 1, 5], ["this Tuesday", 12, 2], ["today", 12, 2], ["tomorrow", 12, 3], ["next Monday", 1, 1],
  ])("on 2026-12-29, reads %s as month %i, weekday %i", (words, month, weekday) => {
    expect(tuesday(`Chicago to Austin ${words}`)).toMatchObject({ origin: { iata: "ORD" }, dest: { iata: "AUS" }, month, weekday, exactDate: true, window: null, carrier: null, unresolved: [] });
  });

  it("puts 'next' in the following calendar week, across a month's end", () => {
    const parse = on(new Date(2026, 0, 27)); // Tuesday, January 27
    expect(parse("ORD to AUS this Friday")).toMatchObject({ month: 1, weekday: 5 }); // January 30
    expect(parse("ORD to AUS next Friday")).toMatchObject({ month: 2, weekday: 5 }); // February 6
    expect(on(new Date(2026, 1, 1))("ORD to AUS next Monday")).toMatchObject({ month: 2, weekday: 1 }); // said on a Sunday
  });

  it("lets a month that was named win, and reads next month", () => {
    const named = tuesday("ORD to AUS next Friday in July");
    expect(named).toMatchObject({ month: 7, weekday: 5 });
    expect(named.exactDate).toBeUndefined();
    expect(tuesday("ORD to AUS next month")).toMatchObject({ month: 1, weekday: null, unresolved: [] });
    expect(tuesday("ORD to AUS Friday")).toMatchObject({ month: null, weekday: 5 });
  });

  it.each([
    ["Dec 20", 12], ["December 20th", 12], ["20 December", 12], ["12/20", 12], ["12/20/2026", 12], ["2026-12-20", 12], ["December 20, 2026", 12],
    ["July 4", 7], ["Jul 4", 7], ["7/4", 7], ["4th of July", 7], ["Fourth of July", 7], ["Independence Day", 7],
    ["Christmas", 12], ["Christmas Eve", 12], ["New Year's Eve", 12], ["New Year’s", 1], ["New Year's Day", 1], ["Thanksgiving", 11], ["Memorial Day", 5], ["Labor Day", 9],
  ])("reads %s as month %i only, without a weekday", (words, month) => {
    for (const text of [`Chicago to Austin ${words}`, `Chicago to Austin on ${words}`]) {
      expect(parse(text), text).toMatchObject({ origin: { iata: "ORD" }, dest: { iata: "AUS" }, month, weekday: null, window: null, exactDate: true, unresolved: [] });
    }
  });

  it("does not take a time, an impossible date or a month alone for a date", () => {
    expect(parse("ORD to AUS July 7 pm")).toMatchObject({ month: 7, hour: 19 });
    expect(parse("ORD to AUS July 7 pm").exactDate).toBeUndefined();
    expect(parse("ORD to AUS July").exactDate).toBeUndefined();
    expect(parse("ORD to AUS 2/30")).toMatchObject({ month: null, unresolved: ["2", "30"] });
  });
});

describe("suggestions", () => {
  it("finds airports by city, code, nickname and old code", () => {
    expect(places.suggest("chic").map((a) => a.iata)).toEqual(["ORD", "MDW"]);
    expect(places.suggest("pbi")[0]?.iata).toBe("DJT");
    expect(places.suggest("nyc").map((a) => a.iata)).toEqual(["LGA", "JFK"]);
    expect(places.suggest("x")).toEqual([]);
  });
});
