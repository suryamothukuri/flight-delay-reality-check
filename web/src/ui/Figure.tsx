/** A headline number in the display face. "100.0%" is one digit wider than the rest, so it shrinks to fit. */
export function Figure({ text }: { text: string }) {
  return <b className={text.length > 5 ? "figure long" : "figure"}>{text}</b>;
}
