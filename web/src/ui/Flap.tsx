/** A split-flap readout. The characters turn once whenever the value changes. */
export function Flap({ text }: { text: string }) {
  return (
    <span className="flap">
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" key={text} className="flap-row">
        {[...text].map((character, i) => (
          <span key={i} className={character === "." ? "flap-cell narrow" : "flap-cell"} style={{ animationDelay: `${i * 45}ms` }}>
            {character}
          </span>
        ))}
      </span>
    </span>
  );
}
