import type { ReactNode } from "react";
import wingLarge from "../assets/wing-1900.avif";
import wingSmall from "../assets/wing-950.avif";

/** The wing photo behind the header and the title. A gradient stands in if it cannot be shown. */
export function Banner() {
  return (
    <div className="banner" aria-hidden="true">
      <img src={wingSmall} srcSet={`${wingSmall} 950w, ${wingLarge} 1900w`} sizes="(max-width: 600px) 60vw, 860px" alt="" fetchPriority="high" />
    </div>
  );
}

/** The page title on the photo, with a line of facts under it. */
export function Hero({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="hero">
      {note}
      <h1>{title}</h1>
      {children}
    </div>
  );
}
