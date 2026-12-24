import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { audit } from "@/core/audit";
import { nextNo } from "@/core/numbers";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { addDays, d, iso, now, todayStr } from "@/core/dates";
import type { SessionUser } from "@/core/auth";
import { taxOn } from "../tax";
import { postVoucher, istDate } from "../accounts";

export class RentError extends Error {}
type Who = { id: string; name: string };
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());
const money = (s: string, what: string, allowZero = false) => { const v = new Decimal(String(s ?? "").trim() || "NaN").toDecimalPlaces(2); if (!v.isFinite() || v.lt(0) || (!allowZero && v.isZero())) throw new RentError(`${what} must be ${allowZero ? "zero or more" : "more than zero"}`); return v; };
const payAcc: Record<string, string> = { CASH: "CASH", UPI: "UPI", CARD: "CARD", BANK: "BANK" };

export async function saveTenant(who: Who, t: { id?: string; name: string; phone?: string; email?: string; taxId?: string; notes?: string; active?: boolean }) {
  if (!t.name.trim()) throw new RentError("Tenant name is required");
  return prisma.$transaction(async (tx) => {
    const data = { name: t.name.trim(), phone: t.phone || null, email: t.email || null, taxId: t.taxId || null, notes: t.notes || null, active: t.active ?? true };
    const row = t.id ? await tx.tenant.update({ where: { id: t.id }, data }) : await tx.tenant.create({ data });
    await audit(tx, who, { action: t.id ? "tenant.update" : "tenant.create", entity: "Tenant", entityId: row.id, newValue: data });
    return row;
  });
}

export async function createAgreement(user: SessionUser, a: { tenantId: string; unit: string; startDate: string; endDate: string; monthlyRent: string; deposit?: string; dueDay?: number; escalations?: { effectiveDate: string; newRent: string }[]; attachmentId?: string }) {
  if (!a.unit.trim()) throw new RentError("Say which shop or space is rented");
  const start = d(a.startDate), end = d(a.endDate);
  if (end <= start) throw new RentError("The agreement must end after it starts");
  const dueDay = a.dueDay ?? 1; if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 28) throw new RentError("Rent due day must be between 1 and 28");
  const rent = money(a.monthlyRent, "Rent");
  return prisma.$transaction(async (tx) => {
    await tx.tenant.findUniqueOrThrow({ where: { id: a.tenantId } });
    const clash = await tx.rentalAgreement.findFirst({ where: { unit: a.unit.trim(), status: "ACTIVE", startDate: { lt: end }, endDate: { gt: start } } });
    if (clash) throw new RentError(`${a.unit} is already let under ${clash.number} for those dates`);
    const ag = await tx.rentalAgreement.create({ data: { number: await nextNo(tx, "seq_agreement", "RA"), tenantId: a.tenantId, unit: a.unit.trim(), startDate: start, endDate: end, monthlyRent: rent, deposit: money(a.deposit ?? "0", "Deposit", true), dueDay, attachmentId: a.attachmentId || null } });
    for (const e of a.escalations ?? []) {
      const ed = d(e.effectiveDate); if (ed <= start || ed >= end) throw new RentError("A rent increase must fall inside the agreement");
      await tx.rentEscalation.create({ data: { agreementId: ag.id, effectiveDate: ed, newRent: money(e.newRent, "New rent") } });
    }
    await audit(tx, user, { action: "rental.create", entity: "RentalAgreement", entityId: ag.id, newValue: { number: ag.number, unit: ag.unit, rent: rent.toString() } });
    return ag;
  });
}

export async function receiveDeposit(user: SessionUser, agreementId: string, method: "CASH" | "BANK" | "UPI" | "CARD", receivedOn: string) {
  return prisma.$transaction(async (tx) => {
    const a = await tx.rentalAgreement.findUniqueOrThrow({ where: { id: agreementId }, include: { tenant: true } });
    if (a.depositReceivedOn) throw new RentError("The deposit has already been received");
    if (dec(a.deposit).lte(0)) throw new RentError("This agreement has no deposit");
    await postVoucher(tx, user, { date: d(receivedOn), kind: "RECEIPT", narration: `Security deposit from ${a.tenant.name} (${a.number})`, sourceKey: `deposit:${a.id}`, lines: [{ acc: payAcc[method], dr: dec(a.deposit) }, { acc: "DEPOSITS", cr: dec(a.deposit) }] });
    await tx.rentalAgreement.update({ where: { id: a.id }, data: { depositReceivedOn: d(receivedOn) } });
    await audit(tx, user, { action: "rental.deposit", entity: "RentalAgreement", entityId: a.id, newValue: { amount: a.deposit.toString() } });
  });
}

export async function refundDeposit(user: SessionUser, agreementId: string, o: { method: "CASH" | "BANK"; deduction?: string; reason?: string }) {
  return prisma.$transaction(async (tx) => {
    const a = await tx.rentalAgreement.findUniqueOrThrow({ where: { id: agreementId } });
    if (a.status !== "ENDED") throw new RentError("End the agreement first");
    if (!a.depositReceivedOn) throw new RentError("No deposit was received");
    if (await tx.voucher.findUnique({ where: { sourceKey: `depositrefund:${a.id}` } })) throw new RentError("The deposit was already settled");
    const ded = money(o.deduction ?? "0", "Deduction", true);
    if (ded.gt(0) && !o.reason?.trim()) throw new RentError("Say why money is being kept from the deposit");
    if (ded.gt(dec(a.deposit))) throw new RentError("Deduction is more than the deposit");
    const back = dec(a.deposit).minus(ded);
    await postVoucher(tx, user, { date: istDate(now()), kind: "PAYMENT", narration: `Deposit settled for ${a.number}${ded.gt(0) ? `; kept ₹${ded}: ${o.reason}` : ""}`, sourceKey: `depositrefund:${a.id}`,
      lines: [{ acc: "DEPOSITS", dr: dec(a.deposit) }, { acc: o.method, cr: back }, { acc: "REV_RENT", cr: ded }] });
    await audit(tx, user, { action: "rental.deposit_settle", entity: "RentalAgreement", entityId: a.id, newValue: { refunded: back.toString(), kept: ded.toString() }, reason: o.reason });
  });
}

export async function endAgreement(user: SessionUser, agreementId: string, reason: string) {
  if (!reason.trim()) throw new RentError("A reason is required");
  await prisma.$transaction(async (tx) => {
    await tx.rentalAgreement.update({ where: { id: agreementId }, data: { status: "ENDED" } });
    await audit(tx, user, { action: "rental.end", entity: "RentalAgreement", entityId: agreementId, reason });
  });
}

// Agreed increases take effect on their dates.
export async function applyEscalations(who: Who | null, asOf = todayStr()) {
  let n = 0;
  const due = await prisma.rentEscalation.findMany({ where: { appliedAt: null, effectiveDate: { lte: d(asOf) }, agreement: { status: "ACTIVE" } }, orderBy: { effectiveDate: "asc" }, include: { agreement: true } });
  for (const e of due) {
    await prisma.$transaction(async (tx) => {
      await tx.rentalAgreement.update({ where: { id: e.agreementId }, data: { monthlyRent: e.newRent } });
      await tx.rentEscalation.update({ where: { id: e.id }, data: { appliedAt: new Date() } });
      await audit(tx, who, { action: "rental.escalation", entity: "RentalAgreement", entityId: e.agreementId, oldValue: { rent: e.agreement.monthlyRent.toString() }, newValue: { rent: e.newRent.toString(), effective: iso(e.effectiveDate) } });
    }); n++;
  }
  return n;
}

// The rent for a month, honouring any increase that has taken effect by its due date.
async function rentOn(agreementId: string, dueDate: Date, base: Decimal) {
  const esc = await prisma.rentEscalation.findMany({ where: { agreementId, effectiveDate: { lte: dueDate } }, orderBy: { effectiveDate: "desc" }, take: 1 });
  return esc.length ? dec(esc[0].newRent) : base;
}
// Raises the month's rent for every agreement that covers it. Running it again changes nothing.
export async function generateDues(who: Who | null, month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new RentError("Month looks like 2026-12");
  const first = d(month + "-01"), last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  const ags = await prisma.rentalAgreement.findMany({ where: { status: "ACTIVE", startDate: { lte: last }, endDate: { gte: first } }, include: { tenant: true } });
  let created = 0;
  for (const a of ags) {
    if (await prisma.rentDue.findUnique({ where: { agreementId_month: { agreementId: a.id, month } } })) continue;
    const dueDate = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(a.dueDay, last.getUTCDate())));
    const rent = await rentOn(a.id, dueDate, dec(a.monthlyRent));
    await prisma.$transaction(async (tx) => {
      const tax = await taxOn("rent", rent, tx);
      const due = await tx.rentDue.create({ data: { agreementId: a.id, month, rent, taxAmount: tax, dueDate } });
      await postVoucher(tx, who, { date: dueDate, kind: "SALES", narration: `Rent ${month} ${a.unit} (${a.tenant.name})`, sourceKey: `rentdue:${due.id}`, sourceType: "RentDue", sourceId: due.id,
        lines: [{ acc: "RENT_AR", dr: rent.plus(tax) }, { acc: "REV_RENT", cr: rent }, { acc: "OUTPUT_TAX", cr: tax }] });
      await audit(tx, who, { action: "rental.due", entity: "RentDue", entityId: due.id, newValue: { agreement: a.number, month, rent: rent.toString(), tax: tax.toString() } });
    }); created++;
  }
  return created;
}

export async function dueBalance(dueId: string) {
  const due = await prisma.rentDue.findUniqueOrThrow({ where: { id: dueId }, include: { payments: true } });
  const owed = dec(due.rent).plus(dec(due.taxAmount)), paid = due.payments.reduce((a, p) => a.plus(dec(p.amount)), new Decimal(0));
  return { due, owed, paid, left: owed.minus(paid) };
}

export async function recordRentPayment(user: SessionUser, dueId: string, p: { amount: string; method: "CASH" | "BANK" | "UPI" | "CARD"; reference?: string; paidOn: string }) {
  const amount = money(p.amount, "Amount");
  if (p.method !== "CASH" && !p.reference?.trim()) throw new RentError("Enter the bank / UPI reference");
  return prisma.$transaction(async (tx) => {
    const due = await tx.rentDue.findUniqueOrThrow({ where: { id: dueId }, include: { payments: true, agreement: { include: { tenant: true } } } });
    const left = dec(due.rent).plus(dec(due.taxAmount)).minus(due.payments.reduce((a, x) => a.plus(dec(x.amount)), new Decimal(0)));
    if (amount.gt(left)) throw new RentError(`Only ₹${left.toFixed(2)} is left to pay for ${due.month}`);
    const row = await tx.rentPayment.create({ data: { dueId, amount, method: p.method, reference: p.reference || null, paidOn: d(p.paidOn), byId: user.id } });
    await postVoucher(tx, user, { date: d(p.paidOn), kind: "RECEIPT", narration: `Rent ${due.month} ${due.agreement.unit} from ${due.agreement.tenant.name}`, sourceKey: `rentpay:${row.id}`, sourceType: "RentPayment", sourceId: row.id, lines: [{ acc: payAcc[p.method], dr: amount }, { acc: "RENT_AR", cr: amount }] });
    await audit(tx, user, { action: "rental.payment", entity: "RentDue", entityId: dueId, newValue: { amount: amount.toString(), method: p.method } });
    return row;
  });
}

// Who has not paid.
export async function unpaidRent() {
  const grace = (await getSetting<number | null>("rentals.overdue_grace_days")) ?? 0;
  const today = d(todayStr());
  const dues = await prisma.rentDue.findMany({ include: { payments: true, agreement: { include: { tenant: true } } }, orderBy: { dueDate: "asc" } });
  return dues.map((x) => { const owed = dec(x.rent).plus(dec(x.taxAmount)); const paid = x.payments.reduce((a, p) => a.plus(dec(p.amount)), new Decimal(0)); return { due: x, left: owed.minus(paid), overdue: addDays(x.dueDate, grace) < today }; }).filter((r) => r.left.gt(0));
}

// Daily housekeeping of the rental book: raise this month's rent, apply increases, and remind.
export async function runRentalJobs(who: Who | null, asOf = todayStr()) {
  await applyEscalations(who, asOf);
  const created = await generateDues(who, asOf.slice(0, 7));
  const remind = await getSetting<number | null>("rentals.end_reminder_days");
  let alerts = 0;
  if (remind != null) {
    const limit = addDays(d(asOf), remind);
    for (const a of await prisma.rentalAgreement.findMany({ where: { status: "ACTIVE", endDate: { lte: limit, gte: d(asOf) } }, include: { tenant: true } })) {
      await prisma.$transaction((tx) => raiseAlert(tx, { type: "RENT_AGREEMENT_ENDING", severity: "MEDIUM", title: `Agreement ${a.number} (${a.tenant.name}, ${a.unit}) ends on ${iso(a.endDate)}`, detail: "Renew it or plan the handover.", entityType: "RentalAgreement", entityId: a.id, dedupeKey: `rent-end:${a.id}`, ownerRole: "accountant" })); alerts++;
    }
  }
  for (const r of await unpaidRent()) if (r.overdue) {
    await prisma.$transaction((tx) => raiseAlert(tx, { type: "RENT_OVERDUE", severity: "MEDIUM", title: `${r.due.agreement.tenant.name} has not paid ₹${r.left.toFixed(2)} rent for ${r.due.month}`, entityType: "RentDue", entityId: r.due.id, dedupeKey: `rent-overdue:${r.due.id}`, ownerRole: "accountant" })); alerts++;
  }
  return { created, alerts };
}
