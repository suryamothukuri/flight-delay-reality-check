import { count } from "../lib/format";

export interface Chip {
  iata: string;
  city: string;
  n: number;
  pick(): void;
}

/** Airports to choose from, with their flights. */
export function AirportChips({ items }: { items: Chip[] }) {
  return (
    <ul className="chips">
      {items.map(({ iata, city, n, pick }) => (
        <li key={iata}>
          <button type="button" className="quiet" onClick={pick}>
            <b className="mono">{iata}</b> {city} <small>{count(n)} flights</small>
          </button>
        </li>
      ))}
    </ul>
  );
}
