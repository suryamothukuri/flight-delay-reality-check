import { useFile } from "../exports/store";
import type { Destination, Hub, RouteFile } from "../exports/types";
import { windowInfo } from "../lib/time";
import { scoreTrip } from "../model/risk";
import { carrierOn } from "./trip";
import type { UrlState } from "./urlState";

/** The hour given to the model: the one in the link, or the usual stand-in for its part of the day. */
export const hourOf = (url: UrlState) => url.hour ?? (url.window && windowInfo(url.window).representativeHour);

/** The 15+ minute model estimate, once a route, month, weekday and time are all known. Otherwise null. */
export function useTripScore(route: RouteFile, hub: Hub, dest: Destination | null, url: UrlState) {
  const hour = hourOf(url);
  const complete = dest && url.month !== null && url.weekday !== null && hour !== null;
  const model = useFile(complete ? "model_eval.json" : null);
  if (!complete || !model.data) return null;
  const carrier = carrierOn(route, dest.dest_id, url.carrier);
  const { probability } = scoreTrip(model.data.risk_breakdown, "is_delay_15", {
    carrier, originId: hub.airport_id, destId: dest.dest_id, month: url.month, weekday: url.weekday, hour, distance: dest.distance,
  });
  return { probability, hour, carrier };
}
