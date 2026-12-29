import type { Counts } from "../exports/types";
import { count, percent } from "../lib/format";
import { Figure } from "../ui/Figure";
import { cancelRate, lateRate, threeHourLateCount, threeHourLateRate } from "../lib/rates";

/** The three headline rates, each with the counts behind it. They always cover every airline. */
export function Readouts({ counts }: { counts: Counts }) {
  return (
    <dl className="readouts">
      <div data-readout="late">
        <dt>15+ min late</dt>
        <dd>
          <Figure text={percent(lateRate(counts))} />
          <small>{count(counts.delayed_15_n)} of completed flights</small>
        </dd>
      </div>
      <div data-readout="severe">
        <dt>3+ hours late</dt>
        <dd>
          <Figure text={percent(threeHourLateRate(counts))} />
          <small>{count(threeHourLateCount(counts))} of completed flights</small>
        </dd>
      </div>
      <div data-readout="canceled">
        <dt>Canceled</dt>
        <dd>
          <Figure text={percent(cancelRate(counts))} />
          <small>{count(counts.cancelled_n)} of scheduled flights, plus {count(counts.diverted_n)} diverted</small>
        </dd>
      </div>
    </dl>
  );
}
