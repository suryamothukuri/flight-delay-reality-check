import type { AirportsFile, Destination, HeatCell, Hub, RouteFile } from "../exports/types";
import type { PlaceIndex } from "../query/places";
import type { UrlState } from "./urlState";

/** What the details drawer is showing. */
export type Detail =
  | { kind: "carrier"; carrier: string }
  | { kind: "route" }
  | { kind: "cell"; title: string; cell: HeatCell };

/** What every view receives. */
export interface ViewProps {
  airports: AirportsFile;
  places: PlaceIndex;
  /** The Top 50 origin selected, if any. */
  hub: Hub | null;
  /** The origin's departures file, once loaded. */
  route: RouteFile | null;
  dest: Destination | null;
  url: UrlState;
  go(change: Partial<UrlState>): void;
  open(detail: Detail): void;
}
