import type { DataWindow, DepWindow } from "../exports/types";

export const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export const WINDOWS: { id: DepWindow; label: string; hours: string; representativeHour: number }[] = [
  { id: "early_morning", label: "Early morning", hours: "5–9 AM", representativeHour: 7 },
  { id: "midday", label: "Midday", hours: "9 AM–3 PM", representativeHour: 12 },
  { id: "afternoon_evening", label: "Afternoon and evening", hours: "3–9 PM", representativeHour: 18 },
  { id: "late_night", label: "Late night", hours: "9 PM–5 AM", representativeHour: 22 },
];

/** The export's departure windows: 05–09, 09–15, 15–21 and 21–05. */
export function windowForHour(hour: number): DepWindow {
  if (hour >= 5 && hour < 9) return "early_morning";
  if (hour >= 9 && hour < 15) return "midday";
  if (hour >= 15 && hour < 21) return "afternoon_evening";
  return "late_night";
}

export const windowInfo = (id: DepWindow) => WINDOWS.find((window) => window.id === id)!;
export const monthName = (month: number) => MONTHS[month - 1] ?? "";
export const weekdayName = (weekday: number) => WEEKDAYS[weekday - 1] ?? "";

export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
}

/** "21:23" to "9:23 PM". */
export function clockLabel(time: string): string {
  const [hour, minute] = time.split(":");
  return hourLabel(Number(hour)).replace(" ", `:${minute} `);
}

/** "2026-10" to "Oct 2026". */
export function shortMonth(yearMonth: string): string {
  const [year, month] = yearMonth.split("-");
  return `${monthName(Number(month)).slice(0, 3)} ${year}`;
}

/** Calendar months the data holds only once, with the one it has: 12 to "Dec 2025". */
export function monthsOnce({ first_month, last_month }: Pick<DataWindow, "first_month" | "last_month">): Map<number, string> {
  const index = (yearMonth: string) => Number(yearMonth.slice(0, 4)) * 12 + Number(yearMonth.slice(5)) - 1;
  const seen = new Map<number, string[]>();
  for (let at = index(first_month); at <= index(last_month); at++) {
    const month = (at % 12) + 1;
    seen.set(month, [...(seen.get(month) ?? []), shortMonth(`${Math.floor(at / 12)}-${String(month).padStart(2, "0")}`)]);
  }
  return new Map([...seen].flatMap(([month, list]) => (list.length === 1 ? [[month, list[0]!] as const] : [])));
}
