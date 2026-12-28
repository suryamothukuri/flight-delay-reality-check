/** Late-rate steps, for fills only. The two palest need an outline on the sky blue. */
export const LATE_BREAKS = [0.12, 0.18, 0.24, 0.32] as const;
export const LATE_COLORS = ["#f5bfae", "#ec9a86", "#de7059", "#b02410", "#6b1206"] as const;

/** Text color that reads on each step (5.3:1 or better). */
export const LATE_TEXT = ["#1a1446", "#1a1446", "#1a1446", "#ffffff", "#ffffff"] as const;

export function lateTier(rate: number): number {
  return LATE_BREAKS.filter((limit) => rate >= limit).length;
}

export const lateColor = (rate: number | null | undefined) =>
  rate == null ? "var(--line)" : LATE_COLORS[lateTier(rate)]!;

export const LATE_LABELS = ["under 12%", "12–18%", "18–24%", "24–32%", "32% or more"] as const;
