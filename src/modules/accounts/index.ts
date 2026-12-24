import Decimal from "decimal.js";
import Papa from "papaparse";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { nextNo } from "@/core/numbers";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { addDays, d, iso, now, todayStr } from "@/core/dates";
import { requestApproval, registerApprovalHandler, registerClosedHandler } from "@/core/approvals";
import type { SessionUser } from "@/core/auth";
import { CHART } from "./chart";
import { billSummary } from "../restaurant";
import { corporateOutstanding } from "../frontoffice";

export class AccountsError extends Error {}
type Who = { id: string; name: string };
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());
const D0 = new Decimal(0);

// The books follow Indian Standard Time dates.
export const istDate = (t: Date) => d(iso(new Date(t.getTime() + 330 * 60000)));

// ---------------------------------------------------------------- the posting engine
type Line = { acc?: string; accountId?: string; dr?: Decimal.Value; cr?: Decimal.Value; dept?: string | null; memo?: string };
export type VoucherInput = { date: Date; kind: string; narration: string; lines: Line[]; sourceKey?: string; sourceType?: string; sourceId?: string; reversesId?: string };

async function accountId(tx: Tx, l: Line): Promise<string> {
  if (l.accountId) return l.accountId;
  const a = await tx.account.findUnique({ where: { sysKey: l.acc! } });
  if (!a) throw new AccountsError(`The books have no account for "${l.acc}". Run the seed or create it under Accounts.`);
  return a.id;
}

// Writes one balanced voucher. Posting the same sourceKey twice returns the first one, so automatic posting is safe to repeat.
export async function postVoucher(tx: Tx, who: Who | null, v: VoucherInput) {
  if (v.sourceKey) { const ex = await tx.voucher.findUnique({ where: { sourceKey: v.sourceKey } }); if (ex) return ex; }
  const lines = v.lines.map((l) => ({ l, dr: new Decimal(l.dr ?? 0).toDecimalPlaces(2), cr: new Decimal(l.cr ?? 0).toDecimalPlaces(2) })).filter((x) => !x.dr.isZero() || !x.cr.isZero());
  if (lines.length < 2) throw new AccountsError("A voucher needs at least two lines");
  for (const x of lines) if (x.dr.lt(0) || x.cr.lt(0) || (!x.dr.isZero() && !x.cr.isZero())) throw new AccountsError("Each line is either a debit or a credit, and not negative");
  const dr = lines.reduce((a, x) => a.plus(x.dr), D0), cr = lines.reduce((a, x) => a.plus(x.cr), D0);
  if (!dr.eq(cr)) throw new AccountsError(`The voucher does not balance: debit ₹${dr.toFixed(2)}, credit ₹${cr.toFixed(2)}`);
  const ids = await Promise.all(lines.map((x) => accountId(tx, x.l)));
  const row = await tx.voucher.create({ data: { number: await nextNo(tx, "seq_voucher", "V"), date: v.date, kind: v.kind, narration: v.narration, sourceKey: v.sourceKey, sourceType: v.sourceType, sourceId: v.sourceId, reversesId: v.reversesId, createdById: who?.id ?? null, createdByName: who?.name ?? "System",
    lines: { create: lines.map((x, i) => ({ accountId: ids[i], debit: x.dr, credit: x.cr, departmentId: x.l.dept ?? null, memo: x.l.memo ?? null })) } } });
  return row;
}

// signed helper: positive = credit side, negative = debit side
const cr = (acc: string, amt: Decimal, extra: Partial<Line> = {}): Line => (amt.gte(0) ? { acc, cr: amt, ...extra } : { acc, dr: amt.neg(), ...extra });
const drl = (acc: string, amt: Decimal, extra: Partial<Line> = {}): Line => (amt.gte(0) ? { acc, dr: amt, ...extra } : { acc, cr: amt.neg(), ...extra });

// ---------------------------------------------------------------- manual entries and corrections
export async function postJournal(user: SessionUser, j: { date: string; narration: string; lines: { accountId: string; debit?: string; credit?: string; departmentId?: string }[] }) {
  if (!j.narration.trim()) throw new AccountsError("Write a narration (why this entry)");
  return prisma.$transaction(async (tx) => {
    const v = await postVoucher(tx, user, { date: d(j.date), kind: "JOURNAL", narration: j.narration.trim(), lines: j.lines.map((l) => ({ accountId: l.accountId, dr: l.debit || 0, cr: l.credit || 0, dept: l.departmentId })) });
    await audit(tx, user, { action: "voucher.journal", entity: "Voucher", entityId: v.id, newValue: { number: v.number } });
    return v;
  });
}

// A past entry is never changed: a correction is a new voucher that cancels it. Both stay visible.
export async function reverseVoucher(user: SessionUser, voucherId: string, reason: string) {
  if (!reason.trim()) throw new AccountsError("A reason is required");
  return prisma.$transaction(async (tx) => {
    const orig = await tx.voucher.findUniqueOrThrow({ where: { id: voucherId }, include: { lines: true } });
    if (orig.reversesId) throw new AccountsError("This entry is itself a correction. Enter a new voucher instead.");
    if (await tx.voucher.findFirst({ where: { reversesId: voucherId } })) throw new AccountsError("This entry has already been corrected");
    const rv = await postVoucher(tx, user, { date: istDate(now()), kind: "REVERSAL", narration: `Correction of ${orig.number}: ${reason.trim()}`, reversesId: orig.id,
      lines: orig.lines.map((l) => ({ accountId: l.accountId, dr: l.credit, cr: l.debit, dept: l.departmentId })) });
    await audit(tx, user, { action: "voucher.reverse", entity: "Voucher", entityId: orig.id, newValue: { reversedBy: rv.number }, reason });
    return rv;
  });
}

// ---------------------------------------------------------------- automatic posting of what the hotel records
const payAcc: Record<string, string> = { CASH: "CASH", UPI: "UPI", CARD: "CARD", BANK: "BANK", CREDIT: "CORP_AR", CHEQUE: "BANK" };
const revAcc: Record<string, string> = { ROOM: "REV_ROOM", EXTRA: "REV_EXTRA", FOOD: "REV_FOOD", BAR: "REV_BAR" };

// Brings the books up to date with guest bills, payments, settled restaurant/bar bills, vendor invoices and payments,
// stock issues, repairs and cash differences. Safe to run any number of times; each source is posted once.
export async function syncPostings(opts: { limit?: number } = {}) {
  const limit = opts.limit ?? 2000;
  const counts: Record<string, number> = {};
  const bump = (k: string) => { counts[k] = (counts[k] ?? 0) + 1; };

  // 1. guest bill lines
  const fl = await prisma.$queryRaw<{ id: string }[]>`SELECT f."id" FROM "FolioLine" f LEFT JOIN "Voucher" v ON v."sourceKey" = 'folioline:' || f."id" WHERE v."id" IS NULL ORDER BY f."createdAt" LIMIT ${limit}`;
  for (const { id } of fl) {
    const l = await prisma.folioLine.findUniqueOrThrow({ where: { id } });
    const amt = dec(l.amount), tax = dec(l.taxAmount);
    await prisma.$transaction(async (tx) => {
      await postVoucher(tx, null, { date: l.serviceDate, kind: "SALES", narration: l.description, sourceKey: `folioline:${id}`, sourceType: "FolioLine", sourceId: id,
        lines: [drl("GUEST_AR", amt.plus(tax)), cr(revAcc[l.kind] ?? "REV_OTHER", amt), cr("OUTPUT_TAX", tax)] });
    }); bump("guest charges");
  }
  // 2. payments (guest bills go against the guest ledger; restaurant/bar bills against sales clearing)
  const pays = await prisma.$queryRaw<{ id: string }[]>`SELECT p."id" FROM "Payment" p LEFT JOIN "Voucher" v ON v."sourceKey" = 'payment:' || p."id" WHERE v."id" IS NULL ORDER BY p."createdAt" LIMIT ${limit}`;
  for (const { id } of pays) {
    const p = await prisma.payment.findUniqueOrThrow({ where: { id } });
    const amt = dec(p.amount), sign = p.kind === "REFUND" ? -1 : 1;
    const other = p.folioId ? "GUEST_AR" : "SALES_CLEARING";
    await prisma.$transaction(async (tx) => {
      await postVoucher(tx, null, { date: istDate(p.createdAt), kind: "RECEIPT", narration: `${p.kind === "REFUND" ? "Refund" : "Payment"} ${p.receiptNo} (${p.method})`, sourceKey: `payment:${id}`, sourceType: "Payment", sourceId: id,
        lines: [drl(payAcc[p.method] ?? "CASH", amt.times(sign)), cr(other, amt.times(sign))] });
    }); bump("payments");
  }
  // 3. restaurant / bar bills when settled: sales and tax recognised, clearing account emptied
  const bills = await prisma.$queryRaw<{ id: string }[]>`SELECT b."id" FROM "Bill" b LEFT JOIN "Voucher" v ON v."sourceKey" = 'bill:' || b."id" WHERE v."id" IS NULL AND b."status" = 'SETTLED' ORDER BY b."closedAt" LIMIT ${limit}`;
  for (const { id } of bills) {
    const s = await billSummary(prisma, id);
    const revenue = s.net.plus(s.adjustments);
    await prisma.$transaction(async (tx) => {
      await postVoucher(tx, null, { date: istDate(s.bill.closedAt ?? now()), kind: "SALES", narration: `${s.bill.outlet === "BAR" ? "Bar" : "Restaurant"} bill ${s.bill.number}`, sourceKey: `bill:${id}`, sourceType: "Bill", sourceId: id,
        lines: [drl("SALES_CLEARING", s.total), cr(s.bill.outlet === "BAR" ? "REV_BAR" : "REV_FOOD", revenue), cr("OUTPUT_TAX", s.tax)] });
    }); bump("restaurant and bar bills");
  }
  // 4. vendor invoices accepted for payment, vendor payments made
  const inv = await prisma.$queryRaw<{ id: string }[]>`SELECT i."id" FROM "VendorInvoice" i LEFT JOIN "Voucher" v ON v."sourceKey" = 'vinv:' || i."id" WHERE v."id" IS NULL AND i."status" IN ('MATCHED','PAID') LIMIT ${limit}`;
  for (const { id } of inv) {
    const i = await prisma.vendorInvoice.findUniqueOrThrow({ where: { id }, include: { vendor: true } });
    await prisma.$transaction(async (tx) => {
      await postVoucher(tx, null, { date: i.invoiceDate, kind: "PURCHASE", narration: `Invoice ${i.invoiceNo} from ${i.vendor.name}`, sourceKey: `vinv:${id}`, sourceType: "VendorInvoice", sourceId: id,
        lines: [{ acc: "INVENTORY", dr: dec(i.amount).minus(dec(i.taxAmount)) }, { acc: "INPUT_TAX", dr: dec(i.taxAmount) }, { acc: "AP", cr: dec(i.amount) }] });
    }); bump("vendor invoices");
  }
  const vps = await prisma.$queryRaw<{ id: string }[]>`SELECT p."id" FROM "VendorPayment" p LEFT JOIN "Voucher" v ON v."sourceKey" = 'vpay:' || p."id" WHERE v."id" IS NULL AND p."status" = 'PAID' LIMIT ${limit}`;
  for (const { id } of vps) {
    const p = await prisma.vendorPayment.findUniqueOrThrow({ where: { id }, include: { invoice: { include: { vendor: true } } } });
    await prisma.$transaction(async (tx) => {
      await postVoucher(tx, null, { date: istDate(p.paidAt ?? p.createdAt), kind: "PAYMENT", narration: `Paid ${p.invoice.vendor.name} for invoice ${p.invoice.invoiceNo} (${p.number})`, sourceKey: `vpay:${id}`, sourceType: "VendorPayment", sourceId: id,
        lines: [{ acc: "AP", dr: dec(p.amount) }, { acc: payAcc[p.method] ?? "BANK", cr: dec(p.amount) }] });
    }); bump("vendor payments");
  }
  // 5. stock issued to departments is a cost of that department
  const iss = await prisma.$queryRaw<{ id: string }[]>`SELECT m."id" FROM "MaterialIssue" m LEFT JOIN "Voucher" v ON v."sourceKey" = 'issue:' || m."id" WHERE v."id" IS NULL LIMIT ${limit}`;
  for (const { id } of iss) {
    const m = await prisma.materialIssue.findUniqueOrThrow({ where: { id } });
    const value = dec(m.qty).times(dec(m.unitCost)).toDecimalPlaces(2);
    if (value.isZero()) continue;
    await prisma.$transaction(async (tx) => {
      await postVoucher(tx, null, { date: istDate(m.at), kind: "JOURNAL", narration: "Stock issued to department", sourceKey: `issue:${id}`, sourceType: "MaterialIssue", sourceId: id,
        lines: [{ acc: "EXP_CONSUMED", dr: value, dept: m.departmentId }, { acc: "INVENTORY", cr: value }] });
    }); bump("stock issues");
  }
  // 6. repair costs (only once the repair is recorded as fixed, i.e. after any approval)
  const tk = await prisma.$queryRaw<{ id: string }[]>`SELECT t."id" FROM "Ticket" t LEFT JOIN "Voucher" v ON v."sourceKey" = 'ticket:' || t."id" WHERE v."id" IS NULL AND t."cost" IS NOT NULL AND t."cost" > 0 AND t."status" IN ('FIXED','CLOSED') LIMIT ${limit}`;
  for (const { id } of tk) {
    const t = await prisma.ticket.findUniqueOrThrow({ where: { id } });
    await prisma.$transaction(async (tx) => {
      await postVoucher(tx, null, { date: istDate(t.fixedAt ?? t.createdAt), kind: "EXPENSE", narration: `Repair ${t.number}: ${t.title}`, sourceKey: `ticket:${id}`, sourceType: "Ticket", sourceId: id,
        lines: [{ acc: "EXP_MAINT", dr: dec(t.cost), dept: t.departmentId }, { acc: "ACCRUED", cr: dec(t.cost) }] });
    }); bump("repairs");
  }
  // 7. cash differences found when a shift was closed
  const sh = await prisma.$queryRaw<{ id: string }[]>`SELECT s."id" FROM "CashShift" s LEFT JOIN "Voucher" v ON v."sourceKey" = 'shift:' || s."id" WHERE v."id" IS NULL AND s."status" = 'CLOSED' AND s."variance" IS NOT NULL AND s."variance" <> 0 LIMIT ${limit}`;
  for (const { id } of sh) {
    const s = await prisma.cashShift.findUniqueOrThrow({ where: { id } });
    const v = dec(s.variance); // + over, - short
    await prisma.$transaction(async (tx) => {
      await postVoucher(tx, null, { date: istDate(s.closedAt ?? now()), kind: "JOURNAL", narration: `Cash ${v.gt(0) ? "over" : "short"} at ${s.desk} (${s.userName})`, sourceKey: `shift:${id}`, sourceType: "CashShift", sourceId: id,
        lines: [drl("CASH", v), cr("EXP_CASH_DIFF", v)] });
    }); bump("cash differences");
  }
  return counts;
}

// ---------------------------------------------------------------- expenses, with the bill attached
export async function recordExpense(user: SessionUser, e: { date: string; accountId: string; departmentId?: string | null; payee: string; amount: string; taxAmount?: string; paidFrom: "PETTY" | "BANK" | "CASH"; narration: string; attachmentId?: string }) {
  if (!e.attachmentId) throw new AccountsError("Attach the bill or a photo of it");
  if (!e.payee.trim() || !e.narration.trim()) throw new AccountsError("Enter who was paid and what for");
  const amount = new Decimal(e.amount || "NaN").toDecimalPlaces(2), tax = new Decimal(e.taxAmount || "0").toDecimalPlaces(2);
  if (!amount.isFinite() || amount.lte(0) || !tax.isFinite() || tax.lt(0)) throw new AccountsError("Amount must be more than zero");
  const total = amount.plus(tax);
  const [limit, pettyLimit] = await Promise.all([getSetting<number | null>("accounts.expense_approval_from"), getSetting<number | null>("accounts.petty_cash_limit")]);
  return prisma.$transaction(async (tx) => {
    const acc = await tx.account.findUniqueOrThrow({ where: { id: e.accountId } });
    if (acc.type !== "EXPENSE") throw new AccountsError("Pick an expense account");
    if (e.paidFrom === "PETTY") {
      if (pettyLimit != null && total.gt(pettyLimit)) throw new AccountsError(`Petty cash can pay at most ₹${pettyLimit} at a time`);
      if ((await accountBalance(tx, "PETTY")).lt(total)) throw new AccountsError("Not enough petty cash. Ask for a top-up.");
    }
    const date = d(e.date);
    const dup = await tx.expense.findFirst({ where: { date, amount, payee: { equals: e.payee.trim(), mode: "insensitive" }, status: { not: "REJECTED" } } });
    const needsApproval = limit != null && total.gte(limit);
    const ex = await tx.expense.create({ data: { number: await nextNo(tx, "seq_expense", "EX"), date, accountId: e.accountId, departmentId: e.departmentId || null, payee: e.payee.trim(), amount, taxAmount: tax, paidFrom: e.paidFrom, narration: e.narration.trim(), attachmentId: e.attachmentId!, possibleDuplicateOfId: dup?.id ?? null, enteredById: user.id, status: needsApproval ? "PENDING_APPROVAL" : "POSTED" } });
    if (dup) await raiseAlert(tx, { type: "DUPLICATE_EXPENSE", severity: "MEDIUM", title: `Expense ${ex.number} looks like ${dup.number} (${ex.payee}, same date and amount)`, detail: "Check it is not entered twice.", entityType: "Expense", entityId: ex.id, dedupeKey: `dup-exp:${ex.id}`, ownerRole: "accountant" });
    if (needsApproval) await requestApproval(user, { actionType: "finance.expense", reason: `${ex.payee}: ${ex.narration}`, amount: total, entityType: "Expense", entityId: ex.id }, tx);
    else await postExpenseVoucher(tx, user, ex.id);
    await audit(tx, user, { action: "expense.record", entity: "Expense", entityId: ex.id, newValue: { number: ex.number, amount: total.toString(), status: ex.status } });
    return ex;
  });
}
async function postExpenseVoucher(tx: Tx, who: Who | null, expenseId: string) {
  const e = await tx.expense.findUniqueOrThrow({ where: { id: expenseId } });
  const v = await postVoucher(tx, who, { date: e.date, kind: "EXPENSE", narration: `${e.payee}: ${e.narration}`, sourceKey: `expense:${e.id}`, sourceType: "Expense", sourceId: e.id,
    lines: [{ accountId: e.accountId, dr: dec(e.amount), dept: e.departmentId }, { acc: "INPUT_TAX", dr: dec(e.taxAmount) }, { acc: e.paidFrom === "PETTY" ? "PETTY" : e.paidFrom === "BANK" ? "BANK" : "CASH", cr: dec(e.amount).plus(dec(e.taxAmount)) }] });
  await tx.expense.update({ where: { id: e.id }, data: { voucherId: v.id } });
}

export async function accountBalance(db: Tx | typeof prisma, sysKey: string, asOf?: Date): Promise<Decimal> {
  const a = await db.account.findUnique({ where: { sysKey } }); if (!a) return D0;
  const r = await db.voucherLine.aggregate({ _sum: { debit: true, credit: true }, where: { accountId: a.id, ...(asOf ? { voucher: { date: { lte: asOf } } } : {}) } });
  const net = dec(r._sum.debit).minus(dec(r._sum.credit));
  return a.type === "ASSET" || a.type === "EXPENSE" ? net : net.neg();
}

// ---------------------------------------------------------------- petty cash
export async function requestPettyCash(user: SessionUser, amount: string, reason: string) {
  const a = new Decimal(amount || "NaN").toDecimalPlaces(2);
  if (!a.isFinite() || a.lte(0)) throw new AccountsError("Amount must be more than zero");
  return prisma.$transaction(async (tx) => {
    const r = await tx.pettyCashRequest.create({ data: { amount: a, reason: reason.trim(), requestedById: user.id } });
    const ar = await requestApproval(user, { actionType: "finance.petty_cash", reason, amount: a, entityType: "PettyCashRequest", entityId: r.id }, tx);
    await tx.pettyCashRequest.update({ where: { id: r.id }, data: { approvalRequestId: ar.id } });
    return r;
  });
}

// ---------------------------------------------------------------- bank, gateway and travel-website matching
export async function importBankStatement(who: Who, accountId: string, csv: string) {
  const acc = await prisma.account.findUniqueOrThrow({ where: { id: accountId } });
  if (acc.type !== "ASSET") throw new AccountsError("Pick the bank or gateway account this statement belongs to");
  const parsed = Papa.parse<Record<string, string>>(csv.trim(), { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase() });
  if (!parsed.data.length) throw new AccountsError("The statement has no rows");
  let added = 0, skipped = 0; const bad: string[] = [];
  for (const [i, r] of parsed.data.entries()) {
    const date = (r.date ?? "").trim(); const desc = (r.description ?? r.narration ?? "").trim();
    let amt: Decimal;
    try { amt = r.amount !== undefined && r.amount !== "" ? new Decimal(r.amount.replace(/,/g, "")) : new Decimal((r.credit || "0").replace(/,/g, "")).minus(new Decimal((r.debit || "0").replace(/,/g, ""))); } catch { bad.push(`row ${i + 2}: amount`); continue; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !amt.isFinite() || amt.isZero()) { bad.push(`row ${i + 2}: needs date (YYYY-MM-DD) and amount`); continue; }
    try { await prisma.bankStatementLine.create({ data: { accountId, date: d(date), description: desc, amount: amt, reference: (r.reference ?? "").trim() || null } }); added++; } catch (e: any) { if (e?.code === "P2002") skipped++; else throw e; }
  }
  await prisma.$transaction((tx) => audit(tx, who, { action: "bank.import", entity: "Account", entityId: accountId, newValue: { added, skipped, bad: bad.length } }));
  return { added, skipped, bad, matched: await autoMatchStatement(who, accountId) };
}

// Pairs statement lines with our own records by reference and amount.
export async function autoMatchStatement(who: Who, accountId: string) {
  const acc = await prisma.account.findUniqueOrThrow({ where: { id: accountId } });
  const methods = acc.sysKey === "UPI" ? ["UPI"] : acc.sysKey === "CARD" ? ["CARD"] : acc.sysKey === "BANK" ? ["BANK"] : ["UPI", "CARD", "BANK"];
  const lines = await prisma.bankStatementLine.findMany({ where: { accountId, status: "UNMATCHED", reference: { not: null } } });
  let matched = 0;
  for (const l of lines) {
    const taken = new Set((await prisma.bankStatementLine.findMany({ where: { matchedType: { in: ["Payment", "VendorPayment"] }, matchedId: { not: null } }, select: { matchedId: true } })).map((x) => x.matchedId));
    let hit: { type: string; id: string } | null = null;
    if (dec(l.amount).gt(0)) {
      const c = await prisma.payment.findMany({ where: { method: { in: methods as any }, kind: { not: "REFUND" }, OR: [{ reference: l.reference }, { gatewayRef: l.reference }], amount: dec(l.amount).abs() } });
      const free = c.filter((p) => !taken.has(p.id)); if (free.length === 1) hit = { type: "Payment", id: free[0].id };
    } else {
      const c = await prisma.vendorPayment.findMany({ where: { status: "PAID", reference: l.reference, amount: dec(l.amount).abs() } });
      const free = c.filter((p) => !taken.has(p.id)); if (free.length === 1) hit = { type: "VendorPayment", id: free[0].id };
    }
    if (hit) { await prisma.bankStatementLine.update({ where: { id: l.id }, data: { status: "MATCHED", matchedType: hit.type, matchedId: hit.id, resolvedById: who.id, resolvedAt: new Date() } }); matched++; }
  }
  return matched;
}

export async function matchStatementLine(who: Who, lineId: string, target: { type: "Payment" | "VendorPayment" | "RentPayment" | "CorporateReceipt"; id: string }) {
  await prisma.$transaction(async (tx) => {
    const l = await tx.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
    if (l.status !== "UNMATCHED") throw new AccountsError("This line is already cleared");
    const exists = target.type === "Payment" ? await tx.payment.findUnique({ where: { id: target.id } }) : target.type === "VendorPayment" ? await tx.vendorPayment.findUnique({ where: { id: target.id } }) : target.type === "RentPayment" ? await tx.rentPayment.findUnique({ where: { id: target.id } }) : await tx.corporateReceipt.findUnique({ where: { id: target.id } });
    if (!exists) throw new AccountsError("That record does not exist");
    await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: "MATCHED", matchedType: target.type, matchedId: target.id, resolvedById: who.id, resolvedAt: new Date() } });
    await audit(tx, who, { action: "bank.match", entity: "BankStatementLine", entityId: lineId, newValue: target });
  });
}
export async function explainStatementLine(who: Who, lineId: string, text: string) {
  if (!text.trim()) throw new AccountsError("Write the explanation");
  await prisma.$transaction(async (tx) => {
    const l = await tx.bankStatementLine.findUniqueOrThrow({ where: { id: lineId } });
    if (l.status !== "UNMATCHED") throw new AccountsError("This line is already cleared");
    await tx.bankStatementLine.update({ where: { id: lineId }, data: { status: "EXPLAINED", explanation: text.trim(), resolvedById: who.id, resolvedAt: new Date() } });
    await audit(tx, who, { action: "bank.explain", entity: "BankStatementLine", entityId: lineId, reason: text });
  });
}

// Money from a travel website: which of our bookings it covers, the commission kept, and anything we do not know.
export async function recordOtaPayout(user: SessionUser, o: { channelId: string; reference: string; receivedOn: string; bookings: { ref: string; amount: string }[]; commission: string }) {
  const commission = new Decimal(o.commission || "0").toDecimalPlaces(2);
  const rows = o.bookings.map((b) => ({ ref: b.ref.trim(), amount: new Decimal(b.amount || "NaN").toDecimalPlaces(2) }));
  if (!rows.length || rows.some((r) => !r.ref || !r.amount.isFinite() || r.amount.lte(0))) throw new AccountsError("List each booking with its amount");
  if (!commission.isFinite() || commission.lt(0)) throw new AccountsError("Commission cannot be negative");
  const gross = rows.reduce((a, r) => a.plus(r.amount), D0);
  if (commission.gt(gross)) throw new AccountsError("Commission is more than the bookings");
  return prisma.$transaction(async (tx) => {
    const ch = await tx.channel.findUniqueOrThrow({ where: { id: o.channelId } });
    const found = await tx.booking.findMany({ where: { channelId: ch.id, OR: [{ externalRef: { in: rows.map((r) => r.ref) } }, { ref: { in: rows.map((r) => r.ref) } }] } });
    const known = new Set(found.flatMap((b) => [b.externalRef, b.ref]));
    const unmatched = rows.filter((r) => !known.has(r.ref)).map((r) => r.ref);
    const net = gross.minus(commission);
    const v = await postVoucher(tx, user, { date: d(o.receivedOn), kind: "RECEIPT", narration: `${ch.name} payout ${o.reference}`, sourceKey: `otapayout:${ch.id}:${o.reference}`, lines: [{ acc: "BANK", dr: net }, { acc: "EXP_OTA", dr: commission }, { acc: "GUEST_AR", cr: gross }] });
    const p = await tx.otaPayout.create({ data: { channelId: ch.id, reference: o.reference, receivedOn: d(o.receivedOn), gross, commission, net, bookingRefs: rows.map((r) => ({ ref: r.ref, amount: r.amount.toString() })), unmatched, voucherId: v.id, createdById: user.id } });
    if (unmatched.length) await raiseAlert(tx, { type: "OTA_PAYOUT_UNMATCHED", severity: "MEDIUM", title: `${ch.name} payout ${o.reference} includes ${unmatched.length} booking(s) we do not have`, detail: unmatched.join(", "), entityType: "OtaPayout", entityId: p.id, dedupeKey: `ota-payout:${p.id}`, ownerRole: "accountant" });
    await audit(tx, user, { action: "ota.payout", entity: "OtaPayout", entityId: p.id, newValue: { gross: gross.toString(), commission: commission.toString(), unmatched } });
    return p;
  });
}

// ---------------------------------------------------------------- what companies owe
export async function recordCorporateReceipt(user: SessionUser, corporateId: string, r: { amount: string; method: "CASH" | "BANK" | "UPI" | "CARD"; reference?: string; receivedOn: string }) {
  const amount = new Decimal(r.amount || "NaN").toDecimalPlaces(2);
  if (!amount.isFinite() || amount.lte(0)) throw new AccountsError("Amount must be more than zero");
  if (r.method !== "CASH" && !r.reference?.trim()) throw new AccountsError("Enter the bank / UPI reference");
  return prisma.$transaction(async (tx) => {
    const c = await tx.corporateAccount.findUniqueOrThrow({ where: { id: corporateId } });
    if (amount.gt(await corporateOutstanding(tx, corporateId))) throw new AccountsError("That is more than the company owes");
    const row = await tx.corporateReceipt.create({ data: { corporateId, amount, method: r.method, reference: r.reference || null, receivedOn: d(r.receivedOn), byId: user.id } });
    await postVoucher(tx, user, { date: d(r.receivedOn), kind: "RECEIPT", narration: `Received from ${c.name}`, sourceKey: `corpreceipt:${row.id}`, lines: [{ acc: payAcc[r.method], dr: amount }, { acc: "CORP_AR", cr: amount }] });
    await audit(tx, user, { action: "corporate.receipt", entity: "CorporateAccount", entityId: corporateId, newValue: { amount: amount.toString() } });
    return row;
  });
}

export async function receivables() {
  const corps = await prisma.corporateAccount.findMany({ where: { active: true }, orderBy: { name: "asc" } });
  const days = await getSetting<number | null>("accounts.receivable_remind_days");
  const out = [];
  for (const c of corps) {
    const owed = await corporateOutstanding(prisma, c.id);
    if (owed.lte(0) && dec(c.creditLimit).lte(0)) continue;
    const oldest = owed.gt(0) ? await prisma.payment.findFirst({ where: { method: "CREDIT", folio: { billToCorporateId: c.id } }, orderBy: { createdAt: "asc" } }) : null;
    const ageDays = oldest ? Math.floor((now().getTime() - oldest.createdAt.getTime()) / 86400000) : 0;
    out.push({ corporate: c, owed, limit: dec(c.creditLimit), overLimit: dec(c.creditLimit).gt(0) && owed.gt(dec(c.creditLimit)), ageDays, remind: owed.gt(0) && days != null && ageDays >= days });
  }
  return out;
}

// ---------------------------------------------------------------- loans and instalments
export async function createLoan(user: SessionUser, l: { name: string; lender: string; principal: string; annualRatePct: string; months: number; startDate: string; receivedInto: "BANK" | "CASH" }) {
  const P = new Decimal(l.principal || "NaN").toDecimalPlaces(2), rate = new Decimal(l.annualRatePct || "NaN");
  if (!P.isFinite() || P.lte(0) || !rate.isFinite() || rate.lt(0) || !Number.isInteger(l.months) || l.months < 1) throw new AccountsError("Check the amount, rate and number of months");
  const r = rate.div(1200);
  const emi = (r.isZero() ? P.div(l.months) : P.times(r).times(r.plus(1).pow(l.months)).div(r.plus(1).pow(l.months).minus(1))).toDecimalPlaces(2);
  return prisma.$transaction(async (tx) => {
    const loan = await tx.loan.create({ data: { name: l.name.trim(), lender: l.lender.trim(), principal: P, annualRatePct: rate, months: l.months, startDate: d(l.startDate), emi } });
    let bal = P;
    for (let n = 1; n <= l.months; n++) {
      const interest = bal.times(r).toDecimalPlaces(2);
      const principal = n === l.months ? bal : emi.minus(interest);
      bal = bal.minus(principal);
      const due = d(l.startDate); due.setUTCMonth(due.getUTCMonth() + n);
      await tx.loanInstalment.create({ data: { loanId: loan.id, no: n, dueDate: due, principal: principal.toDecimalPlaces(2), interest } });
    }
    await postVoucher(tx, user, { date: d(l.startDate), kind: "RECEIPT", narration: `Loan received: ${loan.name} (${loan.lender})`, sourceKey: `loan:${loan.id}`, lines: [{ acc: l.receivedInto, dr: P }, { acc: "LOANS", cr: P }] });
    await audit(tx, user, { action: "loan.create", entity: "Loan", entityId: loan.id, newValue: { principal: P.toString(), emi: emi.toString(), months: l.months } });
    return loan;
  });
}
export async function payInstalment(user: SessionUser, instalmentId: string, from: "BANK" | "CASH") {
  return prisma.$transaction(async (tx) => {
    const i = await tx.loanInstalment.findUniqueOrThrow({ where: { id: instalmentId }, include: { loan: true } });
    if (i.paidVoucherId) throw new AccountsError("This instalment is already paid");
    const earlier = await tx.loanInstalment.findFirst({ where: { loanId: i.loanId, no: { lt: i.no }, paidVoucherId: null } });
    if (earlier) throw new AccountsError(`Instalment ${earlier.no} is unpaid. Pay in order.`);
    const v = await postVoucher(tx, user, { date: istDate(now()), kind: "PAYMENT", narration: `${i.loan.name} instalment ${i.no}`, sourceKey: `emi:${i.id}`, lines: [{ acc: "LOANS", dr: dec(i.principal) }, { acc: "EXP_INTEREST", dr: dec(i.interest) }, { acc: from, cr: dec(i.principal).plus(dec(i.interest)) }] });
    await tx.loanInstalment.update({ where: { id: i.id }, data: { paidVoucherId: v.id, paidAt: new Date() } });
    await audit(tx, user, { action: "loan.pay", entity: "Loan", entityId: i.loanId, newValue: { no: i.no } });
  });
}
export async function remindLoans() {
  const days = await getSetting<number | null>("loans.remind_days"); if (days == null) return 0;
  const lim = addDays(d(todayStr()), days);
  const due = await prisma.loanInstalment.findMany({ where: { paidVoucherId: null, dueDate: { lte: lim } }, include: { loan: true } });
  for (const i of due) await prisma.$transaction((tx) => raiseAlert(tx, { type: "LOAN_DUE", severity: i.dueDate < d(todayStr()) ? "HIGH" : "MEDIUM", title: `${i.loan.name} instalment ${i.no} of ₹${dec(i.principal).plus(dec(i.interest)).toFixed(2)} due ${iso(i.dueDate)}`, entityType: "LoanInstalment", entityId: i.id, dedupeKey: `loan-due:${i.id}`, ownerRole: "accountant" }));
  return due.length;
}
export async function remindReceivables() {
  let n = 0;
  for (const r of await receivables()) {
    if (r.overLimit || r.remind) { n++; await prisma.$transaction((tx) => raiseAlert(tx, { type: "CORPORATE_DUE", severity: r.overLimit ? "HIGH" : "MEDIUM", title: `${r.corporate.name} owes ₹${r.owed.toFixed(2)}${r.overLimit ? ` (over its limit of ₹${r.limit.toFixed(2)})` : ""}`, detail: `Oldest unpaid charge is ${r.ageDays} days old.`, entityType: "CorporateAccount", entityId: r.corporate.id, dedupeKey: `corp-due:${r.corporate.id}:${iso(now()).slice(0, 7)}`, ownerRole: "accountant" })); }
  }
  return n;
}

// ---------------------------------------------------------------- budgets
export async function setBudget(who: Who, departmentId: string, month: string, amount: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new AccountsError("Month looks like 2026-12");
  const a = new Decimal(amount || "NaN").toDecimalPlaces(2); if (!a.isFinite() || a.lt(0)) throw new AccountsError("Budget must be zero or more");
  await prisma.$transaction(async (tx) => {
    await tx.budget.upsert({ where: { departmentId_month: { departmentId, month } }, create: { departmentId, month, amount: a }, update: { amount: a } });
    await audit(tx, who, { action: "budget.set", entity: "Budget", entityId: `${departmentId}:${month}`, newValue: { amount: a.toString() } });
  });
}
const monthRange = (m: string) => { const from = d(m + "-01"); const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0)); return { from, to }; };
export async function budgetVsActual(month: string) {
  const { from, to } = monthRange(month);
  const depts = await prisma.department.findMany({ orderBy: { name: "asc" } });
  const budgets = await prisma.budget.findMany({ where: { month } });
  const exp = await prisma.voucherLine.findMany({ where: { departmentId: { not: null }, account: { type: "EXPENSE" }, voucher: { date: { gte: from, lte: to } } } });
  return depts.map((dp) => { const spent = exp.filter((l) => l.departmentId === dp.id).reduce((a, l) => a.plus(dec(l.debit)).minus(dec(l.credit)), D0); const b = budgets.find((x) => x.departmentId === dp.id); const budget = b ? dec(b.amount) : null; return { department: dp, budget, spent, over: budget != null && spent.gt(budget) }; }).filter((r) => r.budget != null || !r.spent.isZero());
}

// ---------------------------------------------------------------- reports
async function sums(where: object) {
  const g = await prisma.voucherLine.groupBy({ by: ["accountId"], _sum: { debit: true, credit: true }, where });
  const accs = await prisma.account.findMany({ orderBy: { code: "asc" } });
  return accs.map((a) => { const s = g.find((x) => x.accountId === a.id); const debit = dec(s?._sum.debit), credit = dec(s?._sum.credit); return { account: a, debit, credit }; });
}
export async function trialBalance(asOf: string) {
  const rows = (await sums({ voucher: { date: { lte: d(asOf) } } })).filter((r) => !r.debit.isZero() || !r.credit.isZero()).map((r) => { const net = r.debit.minus(r.credit); return { ...r, dr: net.gt(0) ? net : D0, cr: net.lt(0) ? net.neg() : D0 }; });
  const totalDr = rows.reduce((a, r) => a.plus(r.dr), D0), totalCr = rows.reduce((a, r) => a.plus(r.cr), D0);
  return { rows, totalDr, totalCr, balanced: totalDr.eq(totalCr) };
}
export async function profitAndLoss(from: string, to: string) {
  const rows = await sums({ voucher: { date: { gte: d(from), lte: d(to) } } });
  const income = rows.filter((r) => r.account.type === "INCOME").map((r) => ({ account: r.account, amount: r.credit.minus(r.debit) })).filter((r) => !r.amount.isZero());
  const expenses = rows.filter((r) => r.account.type === "EXPENSE").map((r) => ({ account: r.account, amount: r.debit.minus(r.credit) })).filter((r) => !r.amount.isZero());
  const totalIncome = income.reduce((a, r) => a.plus(r.amount), D0), totalExpense = expenses.reduce((a, r) => a.plus(r.amount), D0);
  return { income, expenses, totalIncome, totalExpense, profit: totalIncome.minus(totalExpense) };
}
export async function balanceSheet(asOf: string) {
  const rows = await sums({ voucher: { date: { lte: d(asOf) } } });
  const side = (t: string, creditNormal: boolean) => rows.filter((r) => r.account.type === t).map((r) => ({ account: r.account, amount: creditNormal ? r.credit.minus(r.debit) : r.debit.minus(r.credit) })).filter((r) => !r.amount.isZero());
  const assets = side("ASSET", false), liabilities = side("LIABILITY", true), equity = side("EQUITY", true);
  const earnings = rows.filter((r) => r.account.type === "INCOME").reduce((a, r) => a.plus(r.credit).minus(r.debit), D0).minus(rows.filter((r) => r.account.type === "EXPENSE").reduce((a, r) => a.plus(r.debit).minus(r.credit), D0));
  const tA = assets.reduce((a, r) => a.plus(r.amount), D0), tL = liabilities.reduce((a, r) => a.plus(r.amount), D0), tE = equity.reduce((a, r) => a.plus(r.amount), D0).plus(earnings);
  return { assets, liabilities, equity, earnings, totalAssets: tA, totalLiabilities: tL, totalEquity: tE, balanced: tA.eq(tL.plus(tE)) };
}
export async function cashFlow(from: string, to: string) {
  const cashAccs = await prisma.account.findMany({ where: { sysKey: { in: ["CASH", "PETTY", "BANK", "UPI", "CARD"] } } });
  const lines = await prisma.voucherLine.findMany({ where: { accountId: { in: cashAccs.map((a) => a.id) }, voucher: { date: { gte: d(from), lte: d(to) } } }, include: { voucher: true } });
  const byKind: Record<string, { inflow: Decimal; outflow: Decimal }> = {};
  for (const l of lines) { const k = (byKind[l.voucher.kind] ??= { inflow: D0, outflow: D0 }); k.inflow = k.inflow.plus(dec(l.debit)); k.outflow = k.outflow.plus(dec(l.credit)); }
  const opening = (await sums({ accountId: { in: cashAccs.map((a) => a.id) }, voucher: { date: { lt: d(from) } } })).reduce((a, r) => a.plus(r.debit).minus(r.credit), D0);
  const inflow = Object.values(byKind).reduce((a, k) => a.plus(k.inflow), D0), outflow = Object.values(byKind).reduce((a, k) => a.plus(k.outflow), D0);
  return { opening, byKind, inflow, outflow, closing: opening.plus(inflow).minus(outflow) };
}
export async function ledger(accountId: string, from: string, to: string) {
  const a = await prisma.account.findUniqueOrThrow({ where: { id: accountId } });
  const before = await prisma.voucherLine.aggregate({ _sum: { debit: true, credit: true }, where: { accountId, voucher: { date: { lt: d(from) } } } });
  const lines = await prisma.voucherLine.findMany({ where: { accountId, voucher: { date: { gte: d(from), lte: d(to) } } }, include: { voucher: true }, orderBy: [{ voucher: { date: "asc" } }, { voucher: { number: "asc" } }] });
  const sign = a.type === "ASSET" || a.type === "EXPENSE" ? 1 : -1;
  let bal = dec(before._sum.debit).minus(dec(before._sum.credit)).times(sign);
  const opening = bal;
  const rows = lines.map((l) => { bal = bal.plus(dec(l.debit).minus(dec(l.credit)).times(sign)); return { line: l, balance: bal }; });
  return { account: a, opening, rows, closing: bal };
}
export async function daybook(date: string) {
  return prisma.voucher.findMany({ where: { date: d(date) }, include: { lines: { include: { account: true } } }, orderBy: { number: "asc" } });
}
export async function monthlyReport(month: string) {
  const { from, to } = monthRange(month);
  const [pl, cf, bs, budget] = await Promise.all([profitAndLoss(iso(from), iso(to)), cashFlow(iso(from), iso(to)), balanceSheet(iso(to)), budgetVsActual(month)]);
  return { month, pl, cf, bs, budget };
}

// What was collected vs what the bills say, by payment method (the accountant's daily routine).
export async function collectionsReport(date: string) {
  const start = new Date(date + "T00:00:00+05:30"), end = new Date(iso(addDays(d(date), 1)) + "T00:00:00+05:30");
  const pays = await prisma.payment.findMany({ where: { createdAt: { gte: start, lt: end } } });
  const by: Record<string, { guest: Decimal; outlet: Decimal }> = {};
  for (const p of pays) { const v = p.kind === "REFUND" ? dec(p.amount).neg() : dec(p.amount); const k = (by[p.method] ??= { guest: D0, outlet: D0 }); if (p.folioId) k.guest = k.guest.plus(v); else k.outlet = k.outlet.plus(v); }
  const shifts = await prisma.cashShift.findMany({ where: { status: "CLOSED", closedAt: { gte: start, lt: end } } });
  const unmatched = await prisma.bankStatementLine.count({ where: { status: "UNMATCHED" } });
  return { by, shifts, unmatchedStatementLines: unmatched, openClearing: await accountBalance(prisma, "SALES_CLEARING") };
}

// ---------------------------------------------------------------- tax figures (the rates and filing rules are the hotel's to confirm)
export async function taxReport(from: string, to: string) {
  const f = d(from), t = d(to);
  const lines = await prisma.folioLine.findMany({ where: { serviceDate: { gte: f, lte: t } } });
  const out: Record<string, { taxable: Decimal; tax: Decimal }> = {};
  const add = (k: string, taxable: Decimal, tax: Decimal) => { const r = (out[k] ??= { taxable: D0, tax: D0 }); r.taxable = r.taxable.plus(taxable); r.tax = r.tax.plus(tax); };
  for (const l of lines) add(l.kind === "ROOM" ? "Rooms" : l.kind === "EXTRA" ? "Other guest services" : l.kind === "FOOD" ? "Food (billed to rooms)" : "Bar (billed to rooms)", dec(l.amount), dec(l.taxAmount));
  const start = new Date(from + "T00:00:00+05:30"), end = new Date(iso(addDays(t, 1)) + "T00:00:00+05:30");
  const bills = await prisma.bill.findMany({ where: { status: "SETTLED", closedAt: { gte: start, lt: end } }, select: { id: true, outlet: true } });
  for (const b of bills) { const s = await billSummary(prisma, b.id); add(b.outlet === "BAR" ? "Bar sales" : "Restaurant sales", s.net.plus(s.adjustments), s.tax); }
  const rent = await prisma.rentDue.findMany({ where: { dueDate: { gte: f, lte: t } } });
  for (const r of rent) add("Rent", dec(r.rent), dec(r.taxAmount));
  const invs = await prisma.vendorInvoice.findMany({ where: { invoiceDate: { gte: f, lte: t }, status: { in: ["MATCHED", "PAID"] } } });
  const exps = await prisma.expense.findMany({ where: { date: { gte: f, lte: t }, status: "POSTED" } });
  const inputTax = invs.reduce((a, i) => a.plus(dec(i.taxAmount)), D0).plus(exps.reduce((a, e) => a.plus(dec(e.taxAmount)), D0));
  const outputTax = Object.values(out).reduce((a, r) => a.plus(r.tax), D0);
  const rates = await getSetting<unknown[]>("tax.rates");
  return { from, to, out, outputTax, inputTax, payable: outputTax.minus(inputTax), ratesConfigured: Array.isArray(rates) && rates.length > 0, rates };
}
export function taxReportCsv(r: Awaited<ReturnType<typeof taxReport>>) {
  const rows = [["Category", "Taxable value", "Tax collected"], ...Object.entries(r.out).map(([k, v]) => [k, v.taxable.toFixed(2), v.tax.toFixed(2)]), ["Total tax collected", "", r.outputTax.toFixed(2)], ["Tax paid on purchases and expenses", "", r.inputTax.toFixed(2)], ["Net tax payable", "", r.payable.toFixed(2)]];
  return Papa.unparse(rows);
}

// ---------------------------------------------------------------- approvals
export function registerAccountsHandlers() {
  registerApprovalHandler("finance.petty_cash", async (tx, r) => {
    if (r.entityType !== "PettyCashRequest") return;
    const p = await tx.pettyCashRequest.findUniqueOrThrow({ where: { id: r.entityId! } });
    const v = await postVoucher(tx, null, { date: istDate(now()), kind: "JOURNAL", narration: `Petty cash top-up: ${p.reason}`, sourceKey: `petty:${p.id}`, lines: [{ acc: "PETTY", dr: dec(p.amount) }, { acc: "CASH", cr: dec(p.amount) }] });
    await tx.pettyCashRequest.update({ where: { id: p.id }, data: { status: "APPROVED", voucherId: v.id } });
  });
  registerClosedHandler("finance.petty_cash", async (tx, r) => { if (r.entityType === "PettyCashRequest") await tx.pettyCashRequest.update({ where: { id: r.entityId! }, data: { status: "REJECTED" } }); });
  registerApprovalHandler("finance.expense", async (tx, r) => {
    if (r.entityType !== "Expense") return;
    await tx.expense.update({ where: { id: r.entityId! }, data: { status: "POSTED" } });
    await postExpenseVoucher(tx, null, r.entityId!);
  });
  registerClosedHandler("finance.expense", async (tx, r) => { if (r.entityType === "Expense") await tx.expense.update({ where: { id: r.entityId! }, data: { status: "REJECTED" } }); });
}
registerAccountsHandlers();
export const CHART_ROWS = CHART;
