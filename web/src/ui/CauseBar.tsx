import type { CauseShares } from "../exports/types";
import { count, percent } from "../lib/format";
import { CAUSES } from "../lib/rates";

interface Props {
  causes: CauseShares;
  /** Late flights with no cause reported, left out of the shares. */
  missing: number;
}

/** Shares of delay minutes by the five reported causes. */
export function CauseBar({ causes, missing }: Props) {
  if (!causes.cause_minutes) {
    return <p className="note">No flight here was 15+ minutes late with a reported cause.</p>;
  }
  return (
    <section className="causes" aria-label="Reported causes of delay">
      <h2>What airlines reported as the cause</h2>
      <div className="causes-bar" aria-hidden="true">
        {CAUSES.filter(({ key }) => (causes[key] ?? 0) >= 0.003).map(({ key, color }) => ( // thinner ones are listed below
          <span key={key} style={{ flexGrow: causes[key] ?? 0, background: color }} />
        ))}
      </div>
      <ul className="causes-key">
        {CAUSES.map(({ key, label, color }) => (
          <li key={key}>
            <i style={{ background: color }} aria-hidden="true" />
            {label} <b>{percent(causes[key])}</b>
          </li>
        ))}
      </ul>
      <p className="note">
        Share of delay minutes on flights 15+ minutes late. Ordinary weather is counted in air traffic.
        {missing > 0 && ` ${count(missing)} late ${missing === 1 ? "flight has" : "flights have"} no cause reported.`}
      </p>
    </section>
  );
}
