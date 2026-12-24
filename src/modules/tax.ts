import Decimal from "decimal.js";
import { getSetting } from "@/core/settings";
import type { Tx } from "@/core/db";
import { prisma } from "@/core/db";

type Rate = { name: string; ratePct: number | string; appliesTo: string | string[] };

// Tax comes only from the admin's "tax.rates" setting. Nothing configured = no tax, and screens say so.
export async function taxRates(db: Tx | typeof prisma = prisma): Promise<Rate[]> {
  const v = await getSetting<Rate[] | null>("tax.rates", db);
  return Array.isArray(v) ? v : [];
}
export async function taxOn(kind: "room" | "food" | "bar" | "rent" | string, amount: Decimal, db: Tx | typeof prisma = prisma): Promise<Decimal> {
  const rates = await taxRates(db);
  const pct = rates.filter((r) => [r.appliesTo].flat().includes(kind)).reduce((a, r) => a.plus(new Decimal(r.ratePct)), new Decimal(0));
  return amount.times(pct).div(100).toDecimalPlaces(2);
}
