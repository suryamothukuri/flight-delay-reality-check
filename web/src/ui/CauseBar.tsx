import type { CauseShares } from "../exports/types";
import { count, percent } from "../lib/format";
import { CAUSES } from "../lib/rates";

interface Props {
  causes: CauseShares;
  /** Late flights with no cause reported, left out of the shares. */
  missing: number;
  compact?: boolean;
}

/** Shares of delay minutes by the five reported causes. */
export function CauseBar({ causes, missing, compact }: Props) {
  if (!causes.cause_minutes) {
    return <p className="note">No flight here was 15+ minutes late with a reported cause.</p>;
  }
  const nasStart = (causes.carrier_share ?? 0) + (causes.late_aircraft_share ?? 0);
  const nasEnd = nasStart + (causes.nas_share ?? 0);
  return (
    <section className={compact ? "causes compact" : "causes"} aria-label="Reported causes of delay">
      <div className="causes-head">
        <h2>What airlines reported as the cause</h2>
        <p>
          Share of delay minutes on flights 15+ minutes late.
          {missing > 0 && <> <span className="mono">{count(missing)}</span> late {missing === 1 ? "flight has" : "flights have"} no cause reported.</>}
        </p>
      </div>
      <div className="causes-track">
        <div className="causes-bar" aria-hidden="true">
          {CAUSES.map(({ key, color }) => (
            <span key={key} style={{ flexGrow: causes[key] ?? 0, background: color }} />
          ))}
        </div>
        {(causes.nas_share ?? 0) > 0 && (
          <div className="causes-bracket" style={{ left: `${nasStart * 100}%`, width: `${(nasEnd - nasStart) * 100}%` }}>
            <span className={nasEnd > 0.55 ? "end" : undefined}>Ordinary weather is counted in here</span>
          </div>
        )}
      </div>
      <ul className="causes-key">
        {CAUSES.map(({ key, label, color }) => (
          <li key={key}>
            <i style={{ background: color }} aria-hidden="true" />
            {label} <b className="mono">{percent(causes[key])}</b>
          </li>
        ))}
      </ul>
    </section>
  );
}
