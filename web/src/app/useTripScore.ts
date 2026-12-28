import { useFile } from "../exports/store";
import type { Destination, Hub, RouteFile } from "../exports/types";
import { windowInfo } from "../lib/time";
import { scoreTrip } from "../model/risk";
import { carrierFor } from "./trip";
import type { UrlState } from "./urlState";

/** The 15+ minute model estimate, once a route, month, weekday and time are all known. Otherwise null. */
export function useTripScore(route: RouteFile, hub: Hub, dest: Destination | null, url: UrlState) {
  const complete = dest && url.month !== null && url.weekday !== null && url.window !== null;
  const model = useFile(complete ? "model_eval.json" : null);
  const hour = url.hour ?? (url.window && windowInfo(url.window).representativeHour);
  const { carrier, missing } = dest ? carrierFor(route, dest.dest_id, url.carrier) : { carrier: null, missing: null };
  if (!complete || !model.data || hour === null || !carrier) return null;
  const breakdown = model.data.risk_breakdown;
  const score = scoreTrip(breakdown, "is_delay_15", {
    carrier, originId: hub.airport_id, destId: dest.dest_id, month: url.month!, weekday: url.weekday!, hour, distance: dest.distance,
  });
  return { ...score, hour, carrier, missing, average: 1 / (1 + Math.exp(-breakdown.targets.is_delay_15.intercept)) };
}
export type TripScore = NonNullable<ReturnType<typeof useTripScore>>;
