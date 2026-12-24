import { Prisma } from "@prisma/client";
import { prisma, type Tx } from "./db";

const J = (v: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull => (v === null || v === undefined ? Prisma.JsonNull : (v as Prisma.InputJsonValue));
import { audit, type Actor } from "./audit";

// Registry of admin settings. Defaults are intentionally empty ("not configured"):
// the hotel's real values (tax slabs, liquor hours, charges) are business rules to be confirmed.
export type SettingKind = "time" | "number" | "text" | "json";
export const SETTINGS: Record<string, { label: string; group: string; kind: SettingKind; default: unknown }> = {
  "frontoffice.checkin_time": { label: "Check-in time", group: "Front office", kind: "time", default: null },
  "frontoffice.checkout_time": { label: "Checkout time", group: "Front office", kind: "time", default: null },
  "frontoffice.late_checkout_charge": { label: "Late checkout charge (rule)", group: "Front office", kind: "json", default: null },
  "frontoffice.cancellation_charge": { label: "Cancellation charge (rule)", group: "Front office", kind: "json", default: null },
  "tax.rates": { label: "Tax rates (list of {name, ratePct, appliesTo})", group: "Tax and bills", kind: "json", default: [] },
  "bill.header_text": { label: "Bill header text", group: "Tax and bills", kind: "text", default: "" },
  "bill.footer_text": { label: "Bill footer text", group: "Tax and bills", kind: "text", default: "" },
  "liquor.serving_start": { label: "Serving starts", group: "Liquor", kind: "time", default: null },
  "liquor.serving_end": { label: "Serving ends", group: "Liquor", kind: "time", default: null },
  "liquor.dry_days": { label: "Dry days (list of YYYY-MM-DD)", group: "Liquor", kind: "json", default: [] },
  "liquor.min_age": { label: "Minimum age", group: "Liquor", kind: "number", default: null },
  "liquor.variance_tolerance_ml": { label: "Allowed variance per brand (ml)", group: "Liquor", kind: "number", default: null },
  "rewards.rules": { label: "Reward rules", group: "Rewards and offers", kind: "json", default: null },
  "offers.rules": { label: "Offer rules", group: "Rewards and offers", kind: "json", default: null },
  "docs.expiry_reminder_days": { label: "Remind this many days before expiry", group: "Documents", kind: "number", default: null },
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function coerceSetting(key: string, raw: string): { ok: true; value: unknown } | { ok: false; error: string } {
  const def = SETTINGS[key];
  if (!def) return { ok: false, error: "Unknown setting" };
  const t = raw.trim();
  if (def.kind === "time") {
    if (t === "") return { ok: true, value: null };
    return TIME.test(t) ? { ok: true, value: t } : { ok: false, error: "Use HH:MM (24-hour)" };
  }
  if (def.kind === "number") {
    if (t === "") return { ok: true, value: null };
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 ? { ok: true, value: n } : { ok: false, error: "Enter a non-negative number" };
  }
  if (def.kind === "text") return { ok: true, value: raw };
  if (t === "") return { ok: true, value: def.default };
  try { return { ok: true, value: JSON.parse(t) }; } catch { return { ok: false, error: "Not valid JSON" }; }
}

export async function getSetting<T = unknown>(key: string, db: Tx | typeof prisma = prisma): Promise<T> {
  const row = await db.setting.findUnique({ where: { key } });
  return (row ? row.value : SETTINGS[key]?.default ?? null) as T;
}

export async function getAllSettings(): Promise<Record<string, unknown>> {
  const rows = await prisma.setting.findMany();
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(SETTINGS)) out[k] = SETTINGS[k].default;
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function setSetting(actor: Actor, key: string, value: unknown) {
  if (!SETTINGS[key]) throw new Error("Unknown setting");
  await prisma.$transaction(async (tx) => {
    const old = await getSetting(key, tx);
    if (JSON.stringify(old) === JSON.stringify(value)) return;
    await tx.setting.upsert({
      where: { key },
      create: { key, value: J(value), updatedById: actor?.id },
      update: { value: J(value), updatedById: actor?.id },
    });
    await tx.settingHistory.create({ data: { key, oldValue: J(old), newValue: J(value), changedBy: actor?.id } });
    await audit(tx, actor, { action: "setting.change", entity: "Setting", entityId: key, oldValue: old, newValue: value });
  });
}
