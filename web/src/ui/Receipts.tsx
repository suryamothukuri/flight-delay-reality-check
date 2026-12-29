import { RefundNote } from "./RefundNote";
import { Sheet } from "./Sheet";

/** Definitions, data problems we found, and limits. */
export default function Receipts({ onClose }: { onClose(): void }) {
  return (
    <Sheet title="Receipts and caveats" wide onClose={onClose}>
      <div className="receipts">
        <section>
          <h3>Where the numbers come from</h3>
          <p>
            U.S. DOT Bureau of Transportation Statistics, Marketing Carrier On-Time Performance, which airlines file under
            14 CFR Part 234. It covers <b className="mono">14,281,621</b> domestic nonstop flights from January 2025 to
            October 2026, U.S. territories included. Airport names and positions come from OurAirports. Both are
            public domain. This site is not affiliated with or endorsed by DOT.
          </p>
        </section>
        <section>
          <h3>How our rates differ from DOT's</h3>
          <dl>
            <dt>15+ minutes late</dt>
            <dd>Share of completed flights. DOT also counts canceled and diverted flights as not on time, so its rates are higher.</dd>
            <dt>3+ hours late</dt>
            <dd>Flights that flew and landed 3+ hours late, as a share of completed flights. It is built from counts, never by subtracting one rate from another.</dd>
            <dt>3+ hours late or canceled</dt>
            <dd>Used in the Timing view and the risk model. Diverted flights are left out.</dd>
            <dt>Canceled</dt>
            <dd>Share of all scheduled flights.</dd>
            <dt>Fewer than 30 flights</dt>
            <dd>Shown muted or hatched, because one bad day can swing the rate.</dd>
          </dl>
        </section>
        <section>
          <h3>Causes of delay</h3>
          <p>
            Airlines report the causes themselves. Extreme weather covers only the most severe conditions. Ordinary bad
            weather sits inside the air traffic system (NAS) share, so weather matters more than its own bar shows.
          </p>
          <p>
            <b className="mono">180</b> late flights have no usable cause, <b className="mono">179</b> of them
            Southwest and <b className="mono">1</b> Frontier. From January 2027, Section 511(b) changes what counts
            as an airline-caused delay, so later figures will not compare directly.
          </p>
        </section>
        <section>
          <h3>Fair comparisons</h3>
          <p>
            Airlines are compared only where they compete: same route, month and part of the day. The result covers
            those shared flights and must not be added to a national rate, which covers different flights. We checked
            hundreds of pairs, so a few reversals at single airports could be chance.
          </p>
        </section>
        <section>
          <h3>Changes inside the data</h3>
          <dl>
            <dt><span className="mono">PBI</span> became <span className="mono">DJT</span></dt>
            <dd>West Palm Beach changed code on August 18, 2026. DOT's files use the new code for all of August. We group by DOT airport ID <span className="mono">14027</span>, so it stays one airport. It ranks 53rd by departures, outside the Top 50 we cover as origins.</dd>
            <dt><span className="mono">HA</span> became <span className="mono">AS</span></dt>
            <dd>Hawaiian flights are filed under Alaska from January 1, 2026, so we combine the two throughout.</dd>
            <dt>Alaska aircraft numbers</dt>
            <dd>From January 1 to April 21, 2026, some tail numbers stand for two planes. The aircraft timelines leave out all <span className="mono">97,252</span> Alaska-operated flights from those dates. Other figures keep them.</dd>
            <dt>Spirit stopped flying</dt>
            <dd>Its last flights are on May 1, 2026. Later flights are absent, not counted as canceled.</dd>
            <dt>One missing arrival</dt>
            <dd>A Delta flight from <span className="mono">JFK</span> to <span className="mono">MVY</span> on September 6, 2025 flew but has no arrival record. We count it as completed and not late, and leave it out of the “3+ hours late or canceled” rate.</dd>
          </dl>
        </section>
        <section>
          <h3>Limits of the risk model</h3>
          <p>
            It learned from one year, 2025, and was tested on January to October 2026. A July effect is partly
            July 2025's weather. It knows nothing about the day's weather, inbound aircraft or air traffic. Its factors
            are associations, not proof of cause.
          </p>
          <p>
            It only uses what you know when you book. Everything recorded later is kept out: actual times, delays,
            causes, cancellations, diversions, and the aircraft's tail number, which is blank only on canceled flights and
            would give the answer away.
          </p>
        </section>
        {import.meta.env.VITE_AI_HELPER === "1" && (
          <section>
            <h3>The AI helper</h3>
            <p>
              If the search box cannot read your question, it sends those words to an AI model run by Cloudflare. The model
              only suggests the places, day, time and airline you meant. Every number comes from the data, never from
              the model. We do not store your question, and anything with an email address or a long number is not sent.
            </p>
          </section>
        )}
        <RefundNote />
        <section>
          <h3>When refunds are due</h3>
          <p>
            <a href="https://www.ecfr.gov/current/title-14/section-260.6">14 CFR 260.6</a> says when an airline owes one.{" "}
            <a href="https://www.ecfr.gov/current/title-14/section-260.2">14 CFR 260.2</a> sets the deadline: within 7
            business days for credit cards and 20 calendar days for other payments.
            Whether you qualify depends on your whole itinerary. This data only sees single flights.
          </p>
        </section>
      </div>
    </Sheet>
  );
}
