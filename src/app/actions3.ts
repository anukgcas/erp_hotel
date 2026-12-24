"use server";
import { cookies } from "next/headers";
import { prisma } from "@/core/db";
import { requirePermission, requireUser } from "@/core/rbac";
import { getUser } from "@/lib/session";
import { guard, s, actor } from "@/lib/guard";
import { saveAttachment } from "@/core/files";
import { todayStr } from "@/core/dates";
import * as pu from "@/modules/purchase";
import * as ac from "@/modules/accounts";
import * as rn from "@/modules/rentals";
import * as st from "@/modules/staff";
import * as mt from "@/modules/maintenance";
import "@/modules";

const u = async (perm: string) => requirePermission(await getUser(), perm);
const me = async () => requireUser(await getUser());
async function upload(f: FormData, field: string, who: { id: string; name: string }, entity: string) {
  const file = f.get(field) as File | null; if (!file || !file.size) return undefined;
  return (await saveAttachment(who, entity, "pending", { type: file.type, size: file.size, bytes: async () => new Uint8Array(await file.arrayBuffer()) })).id;
}
const lines = (f: FormData, prefix: string) => [...f.keys()].filter((k) => k.startsWith(prefix)).map((k) => ({ id: k.slice(prefix.length), v: s(f, k) })).filter((x) => x.v !== "");

// ============================================================ purchase and stores
export async function saveVendorAction(f: FormData) {
  const w = await u("vendors:manage");
  return guard("/purchase?tab=vendors", async () => { await pu.saveVendor(actor(w), { id: s(f, "id") || undefined, code: s(f, "code"), name: s(f, "name"), contactName: s(f, "contactName"), phone: s(f, "phone"), email: s(f, "email"), gstin: s(f, "gstin"), paymentTermsDays: Number(s(f, "terms") || 0), notes: s(f, "notes") }); return "Vendor saved"; });
}
export async function raiseRequestAction(f: FormData) {
  const w = await u("purchase:request");
  return guard("/purchase", async () => {
    const ls = lines(f, "qty_").filter((x) => Number(x.v) > 0).map((x) => ({ itemId: x.id, qty: x.v }));
    const mr = await pu.raiseRequest(w, { departmentId: s(f, "departmentId") || null, reason: s(f, "reason"), neededBy: s(f, "neededBy") || undefined, lines: ls });
    return { to: `/purchase/request/${mr.id}`, msg: `Request ${mr.number} sent for approval` };
  });
}
export async function recordQuotationAction(f: FormData) {
  const w = await u("purchase:buy"); const id = s(f, "id");
  return guard(`/purchase/request/${id}`, async () => { await pu.recordQuotation(actor(w), id, s(f, "vendorId"), lines(f, "price_").map((x) => ({ itemId: x.id, unitPrice: x.v })), { reference: s(f, "reference"), note: s(f, "note") }); return "Quotation recorded"; });
}
export async function createPoAction(f: FormData) {
  const w = await u("purchase:buy"); const id = s(f, "id");
  return guard(`/purchase/request/${id}`, async () => { const po = await pu.createPurchaseOrder(w, { quotationId: s(f, "quotationId"), expectedAt: s(f, "expectedAt") || undefined, notCheapestReason: s(f, "reason") || undefined }); return { to: `/purchase/order/${po.id}`, msg: `Order ${po.number} sent for approval` }; });
}
export async function issueStockAction(f: FormData) {
  const w = await u("purchase:receive"); const id = s(f, "id");
  return guard(`/purchase/request/${id}`, async () => { await pu.issueAgainstRequest(actor(w), id, lines(f, "iq_").map((x) => ({ lineId: x.id, qty: x.v }))); return "Stock issued"; });
}
export async function receiveGoodsAction(f: FormData) {
  const w = await u("purchase:receive"); const id = s(f, "id");
  return guard(`/purchase/order/${id}`, async () => {
    const ls = lines(f, "acc_").map((a) => ({ poLineId: a.id, accepted: a.v, rejected: s(f, "rej_" + a.id) || "0", qualityNote: s(f, "note_" + a.id) }));
    for (const r of lines(f, "rej_")) if (!ls.some((l) => l.poLineId === r.id)) ls.push({ poLineId: r.id, accepted: "0", rejected: r.v, qualityNote: s(f, "note_" + r.id) });
    const g = await pu.receiveGoods(actor(w), id, ls, s(f, "note")); return `Goods received: ${g.number}`;
  });
}
export async function enterInvoiceAction(f: FormData) {
  const w = await u("purchase:invoice"); const id = s(f, "poId");
  return guard(id ? `/purchase/order/${id}` : "/purchase?tab=invoices", async () => {
    const att = await upload(f, "bill", actor(w), "VendorInvoice");
    const inv = await pu.enterInvoice(actor(w), { vendorId: s(f, "vendorId"), invoiceNo: s(f, "invoiceNo"), invoiceDate: s(f, "invoiceDate"), poId: id || undefined, amount: s(f, "amount"), taxAmount: s(f, "taxAmount") || "0", attachmentId: att });
    return inv.status === "MATCHED" ? "Invoice matches the order and goods received" : `Invoice saved but does NOT match: ${inv.matchNote}`;
  });
}
export async function clearDuplicateAction(f: FormData) {
  const w = await u("purchase:invoice");
  return guard(s(f, "back") || "/purchase?tab=invoices", async () => { await pu.clearDuplicate(actor(w), s(f, "id"), s(f, "note")); return "Marked as not a duplicate"; });
}
export async function invoiceExceptionAction(f: FormData) {
  const w = await u("purchase:invoice");
  return guard(s(f, "back") || "/purchase?tab=invoices", async () => { await pu.requestInvoiceException(w, s(f, "id"), s(f, "reason")); return "Exception sent for approval"; });
}
export async function vendorPaymentAction(f: FormData) {
  const w = await u("purchase:pay");
  return guard(s(f, "back") || "/purchase?tab=payments", async () => { await pu.requestVendorPayment(w, s(f, "id"), { amount: s(f, "amount"), method: s(f, "method") as any, reference: s(f, "reference") }); return "Payment sent for approval"; });
}

// ============================================================ accounts
export async function postNowAction() {
  await u("acc:view");
  return guard("/accounts", async () => { const r = await ac.syncPostings(); const n = Object.values(r).reduce((a, b) => a + b, 0); return n ? `Posted ${n} new entries: ${Object.entries(r).map(([k, v]) => `${v} ${k}`).join(", ")}` : "Books were already up to date"; });
}
export async function recordExpenseAction(f: FormData) {
  const w = await u("acc:post");
  return guard("/accounts?tab=expenses", async () => {
    const att = await upload(f, "bill", actor(w), "Expense");
    const e = await ac.recordExpense(w, { date: s(f, "date"), accountId: s(f, "accountId"), departmentId: s(f, "departmentId") || null, payee: s(f, "payee"), amount: s(f, "amount"), taxAmount: s(f, "taxAmount") || "0", paidFrom: s(f, "paidFrom") as any, narration: s(f, "narration"), attachmentId: att });
    return e.status === "PENDING_APPROVAL" ? `${e.number} is above the limit and waits for approval` : `Expense ${e.number} recorded`;
  });
}
export async function journalAction(f: FormData) {
  const w = await u("acc:post");
  return guard("/accounts?tab=journal", async () => {
    const ls = [0, 1, 2, 3].map((i) => ({ accountId: s(f, `acc${i}`), debit: s(f, `dr${i}`), credit: s(f, `cr${i}`), departmentId: s(f, `dept${i}`) || undefined })).filter((l) => l.accountId);
    const v = await ac.postJournal(w, { date: s(f, "date"), narration: s(f, "narration"), lines: ls }); return `Voucher ${v.number} posted`;
  });
}
export async function reverseVoucherAction(f: FormData) {
  const w = await u("acc:post");
  return guard("/accounts?tab=daybook", async () => { const v = await ac.reverseVoucher(w, s(f, "id"), s(f, "reason")); return `Corrected with ${v.number}. Both stay in the books.`; });
}
export async function importBankAction(f: FormData) {
  const w = await u("acc:reconcile");
  return guard("/accounts?tab=bank", async () => {
    const file = f.get("file") as File | null; const csv = file && file.size ? await file.text() : s(f, "csv");
    const r = await ac.importBankStatement(actor(w), s(f, "accountId"), csv);
    return `${r.added} lines added, ${r.skipped} already there, ${r.matched} matched automatically${r.bad.length ? `. Problems: ${r.bad.slice(0, 3).join("; ")}` : ""}`;
  });
}
export async function matchLineAction(f: FormData) {
  const w = await u("acc:reconcile");
  return guard("/accounts?tab=bank", async () => {
    const ref = s(f, "receipt");
    const pay = await prisma.payment.findUnique({ where: { receiptNo: ref } });
    if (pay) { await ac.matchStatementLine(actor(w), s(f, "id"), { type: "Payment", id: pay.id }); return "Matched to payment " + ref; }
    const vp = await prisma.vendorPayment.findUnique({ where: { number: ref } });
    if (vp) { await ac.matchStatementLine(actor(w), s(f, "id"), { type: "VendorPayment", id: vp.id }); return "Matched to vendor payment " + ref; }
    throw new Error("No payment with that receipt or payment number");
  });
}
export async function explainLineAction(f: FormData) {
  const w = await u("acc:reconcile");
  return guard("/accounts?tab=bank", async () => { await ac.explainStatementLine(actor(w), s(f, "id"), s(f, "text")); return "Explained"; });
}
export async function pettyCashAction(f: FormData) {
  const w = await u("acc:manage");
  return guard("/accounts?tab=more", async () => { await ac.requestPettyCash(w, s(f, "amount"), s(f, "reason")); return "Sent for approval"; });
}
export async function createLoanAction(f: FormData) {
  const w = await u("acc:manage");
  return guard("/accounts?tab=more", async () => { await ac.createLoan(w, { name: s(f, "name"), lender: s(f, "lender"), principal: s(f, "principal"), annualRatePct: s(f, "rate"), months: Number(s(f, "months")), startDate: s(f, "startDate"), receivedInto: s(f, "into") as any }); return "Loan recorded with its instalments"; });
}
export async function payInstalmentAction(f: FormData) {
  const w = await u("acc:manage");
  return guard("/accounts?tab=more", async () => { await ac.payInstalment(w, s(f, "id"), s(f, "from") as any); return "Instalment paid"; });
}
export async function setBudgetAction(f: FormData) {
  const w = await u("acc:manage");
  return guard("/accounts?tab=more", async () => { await ac.setBudget(actor(w), s(f, "departmentId"), s(f, "month"), s(f, "amount")); return "Budget saved"; });
}
export async function corpReceiptAction(f: FormData) {
  const w = await u("acc:post");
  return guard("/accounts?tab=more", async () => { await ac.recordCorporateReceipt(w, s(f, "corporateId"), { amount: s(f, "amount"), method: s(f, "method") as any, reference: s(f, "reference"), receivedOn: s(f, "receivedOn") || todayStr() }); return "Receipt recorded"; });
}
export async function otaPayoutAction(f: FormData) {
  const w = await u("acc:reconcile");
  return guard("/accounts?tab=more", async () => {
    const rows = s(f, "bookings").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => { const [ref, amount] = l.split(/[,\s]+/); return { ref, amount }; });
    const p = await ac.recordOtaPayout(w, { channelId: s(f, "channelId"), reference: s(f, "reference"), receivedOn: s(f, "receivedOn") || todayStr(), bookings: rows, commission: s(f, "commission") || "0" });
    return `Payout recorded${(p.unmatched as string[]).length ? `. ${(p.unmatched as string[]).length} booking(s) are not in our system` : ""}`;
  });
}

// ============================================================ rentals
export async function saveTenantAction(f: FormData) {
  const w = await u("rent:manage");
  return guard("/rentals", async () => { await rn.saveTenant(actor(w), { id: s(f, "id") || undefined, name: s(f, "name"), phone: s(f, "phone"), email: s(f, "email"), taxId: s(f, "taxId") }); return "Tenant saved"; });
}
export async function createAgreementAction(f: FormData) {
  const w = await u("rent:manage");
  return guard("/rentals", async () => {
    const att = await upload(f, "agreement", actor(w), "RentalAgreement");
    const esc = s(f, "escDate") && s(f, "escRent") ? [{ effectiveDate: s(f, "escDate"), newRent: s(f, "escRent") }] : [];
    const a = await rn.createAgreement(w, { tenantId: s(f, "tenantId"), unit: s(f, "unit"), startDate: s(f, "startDate"), endDate: s(f, "endDate"), monthlyRent: s(f, "rent"), deposit: s(f, "deposit") || "0", dueDay: Number(s(f, "dueDay") || 1), escalations: esc, attachmentId: att });
    return `Agreement ${a.number} saved`;
  });
}
export async function depositAction(f: FormData) {
  const w = await u("rent:manage");
  return guard("/rentals", async () => { await rn.receiveDeposit(w, s(f, "id"), s(f, "method") as any, s(f, "date") || todayStr()); return "Deposit received"; });
}
export async function generateDuesAction(f: FormData) {
  const w = await u("rent:manage");
  return guard("/rentals", async () => { const n = await rn.generateDues(actor(w), s(f, "month") || todayStr().slice(0, 7)); return `${n} rent due(s) raised`; });
}
export async function rentPaymentAction(f: FormData) {
  const w = await u("rent:manage");
  return guard("/rentals", async () => { await rn.recordRentPayment(w, s(f, "id"), { amount: s(f, "amount"), method: s(f, "method") as any, reference: s(f, "reference"), paidOn: s(f, "paidOn") || todayStr() }); return "Rent received"; });
}
export async function endAgreementAction(f: FormData) {
  const w = await u("rent:manage");
  return guard("/rentals", async () => { await rn.endAgreement(w, s(f, "id"), s(f, "reason")); return "Agreement ended"; });
}
export async function refundDepositAction(f: FormData) {
  const w = await u("rent:manage");
  return guard("/rentals", async () => { await rn.refundDeposit(w, s(f, "id"), { method: s(f, "method") as any, deduction: s(f, "deduction") || "0", reason: s(f, "reason") }); return "Deposit settled"; });
}

// ============================================================ staff and attendance
export async function registerDeviceAction(f: FormData) {
  const w = await u("staff:device:manage");
  return guard("/staff/attendance?tab=devices", async () => {
    const r = await st.registerDevice(actor(w), s(f, "code"), s(f, "name"));
    (await cookies()).set("device_key", `${r.device.code}:${r.key}`, { httpOnly: true, maxAge: 60, path: "/staff" });
    return "Device added. Copy its key now; it is shown only once.";
  });
}
export async function linkBiometricAction(f: FormData) {
  const w = await u("staff:manage");
  return guard("/staff/attendance?tab=devices", async () => {
    await prisma.employee.update({ where: { id: s(f, "employeeId") }, data: { biometricId: s(f, "biometricId") || null } });
    await st.relinkPunches(); return "Linked";
  });
}
export async function saveShiftAction(f: FormData) {
  const w = await u("staff:roster");
  return guard("/staff/attendance?tab=roster", async () => { await st.saveShift(actor(w), { code: s(f, "code"), name: s(f, "name"), startTime: s(f, "start"), endTime: s(f, "end"), graceMinutes: Number(s(f, "grace") || 0) }); return "Shift saved"; });
}
export async function setRosterAction(f: FormData) {
  const w = await u("staff:roster");
  return guard("/staff/attendance?tab=roster", async () => {
    const shift = s(f, "shiftId"); const emps = f.getAll("employeeId").map(String);
    for (const e of emps) for (const date of s(f, "dates").split(/[\s,]+/).filter(Boolean)) await st.setRoster(actor(w), e, date, shift === "OFF" ? null : shift);
    return "Roster saved";
  });
}
export async function computeAttendanceAction(f: FormData) {
  await u("staff:attendance");
  return guard("/staff/attendance", async () => { const n = await st.computeAttendance(s(f, "date") || todayStr()); return `Worked out attendance for ${n} people`; });
}
export async function correctionAction(f: FormData) {
  const w = await u("staff:attendance");
  return guard("/staff/attendance", async () => {
    const date = s(f, "date"); const t = (x: string) => (x ? `${date}T${x}:00+05:30` : undefined);
    await st.requestCorrection(w, { employeeId: s(f, "employeeId"), date, newIn: t(s(f, "newIn")), newOut: t(s(f, "newOut")), newStatus: s(f, "newStatus") || undefined, reason: s(f, "reason") });
    return "Correction sent for approval";
  });
}
export async function leaveTypeAction(f: FormData) {
  const w = await u("staff:leave");
  return guard("/staff/leave", async () => { await st.saveLeaveType(actor(w), { code: s(f, "code"), name: s(f, "name"), paid: s(f, "paid") === "yes", yearlyQuota: s(f, "quota") || "0" }); return "Leave type saved"; });
}
export async function requestLeaveAction(f: FormData) {
  const w = await u("self:requests");
  return guard("/staff/leave", async () => { await st.requestLeave(w, s(f, "employeeId"), { typeId: s(f, "typeId"), fromDate: s(f, "from"), toDate: s(f, "to") || s(f, "from"), reason: s(f, "reason"), halfDay: s(f, "half") === "yes" }); return "Leave request sent for approval"; });
}
export async function requestAdvanceAction(f: FormData) {
  const w = await u("self:requests");
  return guard("/staff/leave", async () => { await st.requestAdvance(w, s(f, "employeeId"), { amount: s(f, "amount"), instalments: Number(s(f, "instalments") || 1), reason: s(f, "reason"), method: (s(f, "method") || "CASH") as any }); return "Advance request sent for approval"; });
}
export async function preparePayrollAction(f: FormData) {
  const w = await u("staff:payroll");
  return guard("/staff/payroll", async () => { const r = await st.preparePayroll(w, s(f, "month")); return { to: `/staff/payroll?run=${r.id}`, msg: "Salary prepared from attendance" }; });
}
export async function deductionAction(f: FormData) {
  const w = await u("staff:payroll");
  return guard(`/staff/payroll?run=${s(f, "run")}`, async () => { await st.setOtherDeduction(w, s(f, "id"), s(f, "amount"), s(f, "note")); return "Saved"; });
}
export async function checkPayrollAction(f: FormData) {
  const w = await u("staff:payroll");
  return guard(`/staff/payroll?run=${s(f, "run")}`, async () => { await st.checkPayroll(w, s(f, "run")); return "Checked"; });
}
export async function submitPayrollAction(f: FormData) {
  const w = await u("staff:payroll");
  return guard(`/staff/payroll?run=${s(f, "run")}`, async () => { await st.submitPayroll(w, s(f, "run")); return "Sent to management for approval"; });
}
export async function payPayrollAction(f: FormData) {
  const w = await u("acc:post");
  return guard(`/staff/payroll?run=${s(f, "run")}`, async () => { await st.payPayroll(w, s(f, "run"), s(f, "method") as any); return "Salary paid and posted to the books"; });
}
export async function mealAction(f: FormData) {
  const w = await u("staff:manage");
  return guard("/staff/more", async () => { await st.recordMeal(actor(w), s(f, "employeeId"), s(f, "date") || todayStr(), s(f, "meal"), Number(s(f, "count") || 1)); return "Recorded"; });
}
export async function accommodationAction(f: FormData) {
  const w = await u("staff:manage");
  return guard("/staff/more", async () => { if (s(f, "vacate")) await st.vacateAccommodation(actor(w), s(f, "employeeId"), todayStr()); else await st.assignAccommodation(actor(w), s(f, "employeeId"), s(f, "place"), s(f, "from") || todayStr()); return "Saved"; });
}
export async function startExitAction(f: FormData) {
  const w = await u("staff:manage");
  return guard("/staff/more", async () => { await st.startExit(w, s(f, "employeeId")); return "Leaving checklist started"; });
}
export async function tickExitAction(f: FormData) {
  const w = await u("staff:manage");
  return guard("/staff/more", async () => { await st.tickExitItem(w, s(f, "employeeId"), Number(s(f, "idx")), s(f, "done") === "yes"); });
}
export async function completeExitAction(f: FormData) {
  const w = await u("staff:manage");
  return guard("/staff/more", async () => { await st.completeExit(w, s(f, "employeeId"), { lastDay: s(f, "lastDay") || todayStr(), finalPayment: s(f, "finalPayment") }); return "Marked as left"; });
}

// ============================================================ equipment and servicing
export async function saveEquipmentAction(f: FormData) {
  const w = await u("maint:equipment");
  return guard("/maintenance/equipment", async () => { await mt.saveEquipment(actor(w), { code: s(f, "code"), name: s(f, "name"), location: s(f, "location"), departmentId: s(f, "departmentId") || undefined, purchaseDate: s(f, "purchaseDate") || undefined, cost: s(f, "cost") || undefined, warrantyUntil: s(f, "warrantyUntil") || undefined, supplier: s(f, "supplier") }); return "Equipment saved"; });
}
export async function addScheduleAction(f: FormData) {
  const w = await u("maint:equipment");
  return guard("/maintenance/equipment", async () => { await mt.addSchedule(actor(w), { equipmentId: s(f, "equipmentId"), title: s(f, "title"), everyDays: Number(s(f, "everyDays")), firstDue: s(f, "firstDue"), leadDays: Number(s(f, "leadDays") || 0) }); return "Schedule saved"; });
}
export async function saveAmcAction(f: FormData) {
  const w = await u("maint:equipment");
  return guard("/maintenance/equipment", async () => { await mt.saveAmc(actor(w), { equipmentId: s(f, "equipmentId"), vendorName: s(f, "vendorName"), startDate: s(f, "startDate"), endDate: s(f, "endDate"), cost: s(f, "cost") || "0" }); return "Contract saved"; });
}
export async function runMaintJobsAction() {
  await u("maint:equipment");
  return guard("/maintenance/equipment", async () => { const a = await mt.runSchedules(), b = await mt.escalateOverdue(), c = await mt.warnAmcEnding(), r = await mt.recurringFaults(); return `${a} service job(s) made, ${b} escalated, ${c} contract warning(s), ${r.length} repeat fault(s) found`; });
}
export async function runRentalJobsAction() {
  const w = await u("rent:manage");
  return guard("/rentals", async () => { const r = await rn.runRentalJobs(actor(w)); return `${r.created} rent due(s) raised, ${r.alerts} reminder(s)`; });
}
