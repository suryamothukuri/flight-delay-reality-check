/** Late-rate steps, for fills only: one hue from light to dark, shared by the map and the timing grid. */
export const LATE_BREAKS = [0.12, 0.16, 0.2, 0.24, 0.28, 0.32, 0.4, 0.5] as const;
export const LATE_COLORS = ["#fdd3c7", "#f8b7a5", "#f29a85", "#e87a65", "#dc5c48", "#c33724", "#9c2313", "#72190d", "#47100a"] as const;
export const LATE_LABELS = ["under 12%", "12–16%", "16–20%", "20–24%", "24–28%", "28–32%", "32–40%", "40–50%", "50% or more"] as const;

/** Text color that reads on each step (4.6:1 or better). */
export const LATE_TEXT = ["#1a1446", "#1a1446", "#1a1446", "#1a1446", "#1a1446", "#ffffff", "#ffffff", "#ffffff", "#ffffff"] as const;

/** A step mostly washed out to gray, for cells too small to be ranked. Dark text reads on every one. */
export const fade = (color: string) =>
  `#${[1, 3, 5].map((i) => Math.round(parseInt(color.slice(i, i + 2), 16) * 0.18 + parseInt("f1f3f7".slice(i - 1, i + 1), 16) * 0.82).toString(16).padStart(2, "0")).join("")}`;

export function lateTier(rate: number): number {
  return LATE_BREAKS.filter((limit) => rate >= limit).length;
}

/** Steps under 3:1 against white land. Lines in these colors need an outline. */
export const isPale = (rate: number) => lateTier(rate) < 4;

export const lateColor = (rate: number | null | undefined) =>
  rate == null ? "var(--line)" : LATE_COLORS[lateTier(rate)]!;
