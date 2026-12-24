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
  "tasks.remind_after_minutes": { label: "Remind the person when a task is this many minutes late", group: "Tasks", kind: "number", default: null },
  "tasks.escalate_after_minutes": { label: "Send a task to a senior person when it is this many minutes late", group: "Tasks", kind: "number", default: null },
  "docs.remind_days": { label: "Remind about documents this many days before they expire", group: "Documents", kind: "number", default: null },
  "rewards.rules": { label: "Reward rules: { earn: [ { source: ROOM | RESTAURANT | BAR, pointsPer100: number } ] }", group: "Rewards and offers", kind: "json", default: null },
  "offers.rules": { label: "Offer rules: { minDaysBetweenOffers: number }", group: "Rewards and offers", kind: "json", default: null },
  "checks.discount_alert_pct": { label: "Alert when a room discount is more than this % of room charges", group: "Revenue protection", kind: "number", default: null },
  "network.probe_url": { label: "Internet check address (blank = default)", group: "Network", kind: "text", default: "" },
  "ota.stale_minutes": { label: "Warn if a travel website has not been updated for (minutes)", group: "Online booking", kind: "number", default: null },
  "maintenance.spend_limit": { label: "Repair spend needing approval from (₹)", group: "Maintenance", kind: "number", default: null },
  "purchase.match_tolerance": { label: "Invoice may differ from order/goods received by up to (₹)", group: "Purchase", kind: "number", default: null },
  "accounts.expense_approval_from": { label: "Expenses of this amount (₹) or more need approval", group: "Accounts", kind: "number", default: null },
  "accounts.petty_cash_limit": { label: "Petty cash: largest single payment (₹)", group: "Accounts", kind: "number", default: null },
  "accounts.receivable_remind_days": { label: "Remind when a company has owed money for this many days", group: "Accounts", kind: "number", default: null },
  "loans.remind_days": { label: "Remind this many days before a loan instalment", group: "Accounts", kind: "number", default: null },
  "rentals.end_reminder_days": { label: "Remind this many days before a rental agreement ends", group: "Rentals", kind: "number", default: null },
  "rentals.overdue_grace_days": { label: "Rent counts as late after this many days", group: "Rentals", kind: "number", default: null },
  "attendance.full_day_minutes": { label: "Minutes worked for a full day", group: "Staff", kind: "number", default: null },
  "attendance.half_day_minutes": { label: "Minutes worked for a half day", group: "Staff", kind: "number", default: null },
  "leave.max_per_department_per_day": { label: "Warn when more than this many people of a department are on leave the same day", group: "Staff", kind: "number", default: null },
  "payroll.days_basis": { label: "Days a month counts as for salary (blank = actual days in the month)", group: "Staff", kind: "number", default: null },
  "maintenance.escalate_hours": { label: "Escalate a ticket not closed within this many hours of its target time", group: "Maintenance", kind: "number", default: null },
  "maintenance.recurring_count": { label: "Flag a fault that happens this many times...", group: "Maintenance", kind: "number", default: null },
  "maintenance.recurring_days": { label: "...within this many days", group: "Maintenance", kind: "number", default: null },
  "maintenance.amc_remind_days": { label: "Warn this many days before an AMC ends", group: "Maintenance", kind: "number", default: null },
  "dev.simulate_internet_down": { label: "TESTING: pretend the internet is down (true/blank)", group: "Testing", kind: "text", default: "" },
  "dev.mock_ota_down": { label: "TESTING: pretend the travel website is unreachable (true/blank)", group: "Testing", kind: "text", default: "" },
  "dev.mock_whatsapp_down": { label: "TESTING: pretend WhatsApp is unreachable (true/blank)", group: "Testing", kind: "text", default: "" },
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
