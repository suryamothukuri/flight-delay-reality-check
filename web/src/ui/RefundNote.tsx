/** Wording checked against 14 CFR 260.2 and 260.6 in the eCFR (last amended August 12, 2024). */
export function RefundNote() {
  return (
    <section className="refund">
      <h3>3+ hours late, refund threshold</h3>
      <p>
        If a domestic flight is canceled or would arrive 3+ hours late, DOT rules entitle you to a refund, but only
        if you choose not to travel and turn down rebooking and other compensation. Taking the late flight
        gives up this right.
      </p>
      <p>
        The same condition applies to other significant changes, such as leaving 3+ hours early, an added
        connection, a different airport or an involuntary downgrade.
      </p>
      <p>
        <a href="https://www.ecfr.gov/current/title-14/chapter-II/subchapter-A/part-260">Read 14 CFR Part 260</a>
      </p>
    </section>
  );
}
