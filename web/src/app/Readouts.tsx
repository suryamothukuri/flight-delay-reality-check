import type { Counts } from "../exports/types";
import { lateColor } from "../lib/colors";
import { count, percent } from "../lib/format";
import { cancelRate, lateRate, threeHourLateCount, threeHourLateRate } from "../lib/rates";
import { Flap } from "../ui/Flap";

/** The three headline rates, each with the counts behind it. */
export function Readouts({ counts }: { counts: Counts }) {
  const late = lateRate(counts);
  return (
    <dl className="readouts">
      <div data-readout="late">
        <dt><i style={{ background: lateColor(late) }} aria-hidden="true" />15+ min late</dt>
        <dd>
          <Flap text={percent(late)} />
          <small><span className="mono">{count(counts.delayed_15_n)}</span> of completed flights</small>
        </dd>
      </div>
      <div data-readout="severe">
        <dt><i className="solid" aria-hidden="true" />3+ hours late</dt>
        <dd>
          <Flap text={percent(threeHourLateRate(counts))} />
          <small><span className="mono">{count(threeHourLateCount(counts))}</span> of completed flights</small>
        </dd>
      </div>
      <div data-readout="canceled">
        <dt><i className="hatched" aria-hidden="true" />Canceled</dt>
        <dd>
          <Flap text={percent(cancelRate(counts))} />
          <small>
            <span className="mono">{count(counts.cancelled_n)}</span> of scheduled flights, plus{" "}
            <span className="mono">{count(counts.diverted_n)}</span> diverted
          </small>
        </dd>
      </div>
    </dl>
  );
}
