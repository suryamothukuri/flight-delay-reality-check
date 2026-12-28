/** Late-rate steps. The darkest is for fills only: it is too dark for text on these surfaces. */
export const LATE_BREAKS = [0.12, 0.18, 0.24, 0.32] as const;
export const LATE_COLORS = ["#7A6233", "#96742F", "#B88A2C", "#DBA632", "#F7CB66"] as const;

export function lateTier(rate: number): number {
  return LATE_BREAKS.filter((limit) => rate >= limit).length;
}

export const lateColor = (rate: number | null | undefined) =>
  rate == null ? "var(--line)" : LATE_COLORS[lateTier(rate)]!;

export const LATE_LABELS = ["under 12%", "12–18%", "18–24%", "24–32%", "32% or more"] as const;
