import Decimal from "decimal.js";

// Money is always Decimal (NUMERIC in Postgres). Never use JS numbers for amounts.
Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export function money(v: string | number | Decimal | null | undefined): Decimal {
  if (v === null || v === undefined || v === "") throw new Error("amount is required");
  const d = new Decimal(typeof v === "number" ? v.toString() : v);
  if (!d.isFinite()) throw new Error("invalid amount");
  return d;
}

export function parseMoney(s: string): Decimal | null {
  const t = s.trim().replace(/,/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return null;
  return new Decimal(t);
}

export const fmt = (v: Decimal | string | null | undefined) =>
  v === null || v === undefined ? "" : new Decimal(v.toString()).toFixed(2);
