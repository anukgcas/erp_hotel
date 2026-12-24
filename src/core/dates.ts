// Stays are whole dates in the hotel's own time zone (Asia/Kolkata). Dates are stored as UTC-midnight DATE values.
let fixedNow: Date | null = null;
export const setNow = (d: Date | null) => { fixedNow = d; }; // tests only
export const now = () => fixedNow ?? new Date();

export function todayStr(): string {
  return now().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}
export function d(s: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("Use a date like 2026-12-25");
  const x = new Date(s + "T00:00:00Z");
  if (isNaN(x.getTime()) || x.toISOString().slice(0, 10) !== s) throw new Error("Not a real date: " + s);
  return x;
}
export const iso = (x: Date) => x.toISOString().slice(0, 10);
export const addDays = (x: Date, n: number) => new Date(x.getTime() + n * 86400000);
export const nightsBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86400000);
export function eachDate(from: Date, toExclusive: Date): Date[] {
  const out: Date[] = []; for (let x = from; x < toExclusive; x = addDays(x, 1)) out.push(x); return out;
}
