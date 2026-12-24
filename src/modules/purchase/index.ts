import Decimal from "decimal.js";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { nextNo } from "@/core/numbers";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { d, todayStr } from "@/core/dates";
import { requestApproval, registerApprovalHandler, registerClosedHandler } from "@/core/approvals";
import type { SessionUser } from "@/core/auth";
import { onHand, postLedger, totalOnHand } from "../stock";

export class PurchaseError extends Error {}
type Who = { id: string; name: string };
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());
const money = (s: string, what: string) => {
  const v = new Decimal(String(s || "").trim() || "NaN");
  if (!v.isFinite() || v.lte(0)) throw new PurchaseError(`${what} must be more than zero`);
  return v.toDecimalPlaces(2);
};
const qty3 = (s: string, what = "Quantity") => {
  const v = new Decimal(String(s || "").trim() || "NaN");
  if (!v.isFinite() || v.lte(0)) throw new PurchaseError(`${what} must be more than zero`);
  return v.toDecimalPlaces(3);
};

// ---------------------------------------------------------------- vendors
export async function saveVendor(who: Who, v: { id?: string; code: string; name: string; contactName?: string; phone?: string; email?: string; gstin?: string; paymentTermsDays?: number; notes?: string; active?: boolean }) {
  if (!v.code.trim() || !v.name.trim()) throw new PurchaseError("Vendor code and name are required");
  return prisma.$transaction(async (tx) => {
    const data = { code: v.code.trim(), name: v.name.trim(), contactName: v.contactName || null, phone: v.phone || null, email: v.email || null, gstin: v.gstin || null, paymentTermsDays: v.paymentTermsDays ?? 0, notes: v.notes || null, active: v.active ?? true };
    const ex = v.id ? await tx.vendor.findUnique({ where: { id: v.id } }) : await tx.vendor.findUnique({ where: { code: data.code } });
    const row = ex ? await tx.vendor.update({ where: { id: ex.id }, data }) : await tx.vendor.create({ data });
    await audit(tx, who, { action: ex ? "vendor.update" : "vendor.create", entity: "Vendor", entityId: row.id, oldValue: ex ?? undefined, newValue: data });
    return row;
  });
}

// ---------------------------------------------------------------- 1. material request
export async function raiseRequest(user: SessionUser, i: { departmentId?: string | null; reason: string; neededBy?: string; lines: { itemId: string; qty: string }[] }) {
  if (!i.lines.length) throw new PurchaseError("Add at least one item");
  if (!i.reason.trim()) throw new PurchaseError("Say why it is needed");
  return prisma.$transaction(async (tx) => {
    const items = await tx.item.findMany({ where: { id: { in: i.lines.map((l) => l.itemId) } } });
    if (items.length !== new Set(i.lines.map((l) => l.itemId)).size) throw new PurchaseError("An item in the list does not exist (or is repeated)");
    const mr = await tx.materialRequest.create({ data: { number: await nextNo(tx, "seq_mr", "MR"), departmentId: i.departmentId || null, requestedById: user.id, requestedByName: user.name, reason: i.reason.trim(), neededBy: i.neededBy ? d(i.neededBy) : null,
      lines: { create: i.lines.map((l) => ({ itemId: l.itemId, qty: qty3(l.qty) })) } }, include: { lines: true } });
    const est = mr.lines.reduce((a, l) => a.plus(dec(l.qty).times(dec(items.find((x) => x.id === l.itemId)!.cost))), new Decimal(0));
    const ar = await requestApproval(user, { actionType: "purchase.request", reason: i.reason, amount: est, entityType: "MaterialRequest", entityId: mr.id }, tx);
    await tx.materialRequest.update({ where: { id: mr.id }, data: { approvalRequestId: ar.id } });
    await audit(tx, user, { action: "purchase.request", entity: "MaterialRequest", entityId: mr.id, newValue: { number: mr.number, lines: i.lines.length } });
    return mr;
  });
}

// ---------------------------------------------------------------- 2. quotations side by side
export async function recordQuotation(who: Who, requestId: string, vendorId: string, lines: { itemId: string; unitPrice: string }[], o: { reference?: string; validUntil?: string; note?: string } = {}) {
  return prisma.$transaction(async (tx) => {
    const mr = await tx.materialRequest.findUniqueOrThrow({ where: { id: requestId }, include: { lines: true } });
    if (mr.status !== "APPROVED") throw new PurchaseError("The request must be approved before quotations are recorded");
    const vendor = await tx.vendor.findUniqueOrThrow({ where: { id: vendorId } });
    if (!vendor.active) throw new PurchaseError("This vendor is not active");
    if (await tx.quotation.findUnique({ where: { requestId_vendorId: { requestId, vendorId } } })) throw new PurchaseError("This vendor's quotation is already recorded for this request");
    const want = new Set(mr.lines.map((l) => l.itemId));
    for (const l of lines) if (!want.has(l.itemId)) throw new PurchaseError("A quoted item is not on the request");
    if (!lines.length) throw new PurchaseError("Enter at least one price");
    const q = await tx.quotation.create({ data: { requestId, vendorId, reference: o.reference || null, validUntil: o.validUntil ? d(o.validUntil) : null, note: o.note || null, recordedById: who.id,
      lines: { create: lines.map((l) => ({ itemId: l.itemId, qty: mr.lines.find((m) => m.itemId === l.itemId)!.qty, unitPrice: money(l.unitPrice, "Price") })) } } });
    for (const l of lines) await tx.itemPrice.create({ data: { itemId: l.itemId, vendorId, price: money(l.unitPrice, "Price"), source: "QUOTATION" } });
    await audit(tx, who, { action: "purchase.quotation", entity: "MaterialRequest", entityId: requestId, newValue: { vendor: vendor.name, lines: lines.length } });
    return q;
  });
}

export async function compareQuotations(requestId: string) {
  const mr = await prisma.materialRequest.findUniqueOrThrow({ where: { id: requestId }, include: { lines: true } });
  const quotes = await prisma.quotation.findMany({ where: { requestId }, include: { lines: true, vendor: true }, orderBy: { createdAt: "asc" } });
  const rows = mr.lines.map((l) => ({ itemId: l.itemId, qty: dec(l.qty), prices: quotes.map((q) => { const x = q.lines.find((y) => y.itemId === l.itemId); return x ? dec(x.unitPrice) : null; }) }));
  const totals = quotes.map((q) => ({ quotationId: q.id, vendorId: q.vendorId, vendor: q.vendor.name, complete: mr.lines.every((l) => q.lines.some((y) => y.itemId === l.itemId)), total: q.lines.reduce((a, l) => a.plus(dec(l.qty).times(dec(l.unitPrice))), new Decimal(0)) }));
  const comparable = totals.filter((t) => t.complete);
  const cheapest = comparable.length ? comparable.reduce((a, b) => (b.total.lt(a.total) ? b : a)) : null;
  return { request: mr, quotes, rows, totals, cheapestQuotationId: cheapest?.quotationId ?? null };
}

// ---------------------------------------------------------------- 3. purchase order (needs approval)
export async function createPurchaseOrder(user: SessionUser, o: { quotationId: string; expectedAt?: string; notCheapestReason?: string }) {
  return prisma.$transaction(async (tx) => {
    const q = await tx.quotation.findUniqueOrThrow({ where: { id: o.quotationId }, include: { lines: true, request: true, vendor: true } });
    if (q.request.status !== "APPROVED" && q.request.status !== "ORDERED") throw new PurchaseError("The request is not approved");
    if (!q.vendor.active) throw new PurchaseError("This vendor is not active");
    if (await tx.purchaseOrder.findFirst({ where: { quotationId: q.id, status: { in: ["PENDING_APPROVAL", "APPROVED", "PARTIAL", "RECEIVED"] } } })) throw new PurchaseError("An order already exists for this quotation");
    const cmp = await compareQuotations(q.requestId);
    const mine = cmp.totals.find((t) => t.quotationId === q.id)!;
    if (!mine.complete) throw new PurchaseError("This quotation does not price every item on the request");
    if (cmp.cheapestQuotationId && cmp.cheapestQuotationId !== q.id && !o.notCheapestReason?.trim()) {
      const best = cmp.totals.find((t) => t.quotationId === cmp.cheapestQuotationId)!;
      throw new PurchaseError(`This is not the cheapest quotation (${best.vendor} is lower). Give the reason for choosing it.`);
    }
    const total = q.lines.reduce((a, l) => a.plus(dec(l.qty).times(dec(l.unitPrice))), new Decimal(0)).toDecimalPlaces(2);
    const po = await tx.purchaseOrder.create({ data: { number: await nextNo(tx, "seq_po", "PO"), requestId: q.requestId, vendorId: q.vendorId, quotationId: q.id, total, expectedAt: o.expectedAt ? d(o.expectedAt) : null, notCheapestReason: cmp.cheapestQuotationId !== q.id ? o.notCheapestReason!.trim() : null, createdById: user.id,
      lines: { create: q.lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice })) } } });
    await requestApproval(user, { actionType: "purchase.order", reason: `Order ${po.number} to ${q.vendor.name}${po.notCheapestReason ? `. Not the cheapest: ${po.notCheapestReason}` : ""}`, amount: total, entityType: "PurchaseOrder", entityId: po.id }, tx);
    await audit(tx, user, { action: "purchase.po_create", entity: "PurchaseOrder", entityId: po.id, newValue: { number: po.number, total: total.toString(), vendor: q.vendor.name, notCheapest: po.notCheapestReason } });
    return po;
  });
}

// ---------------------------------------------------------------- 4. goods received (counted and checked by the store keeper)
export async function receiveGoods(who: Who, poId: string, lines: { poLineId: string; accepted: string; rejected?: string; qualityNote?: string }[], note?: string) {
  const entries = lines.filter((l) => new Decimal(l.accepted || "0").gt(0) || new Decimal(l.rejected || "0").gt(0));
  if (!entries.length) throw new PurchaseError("Enter the quantity received");
  return prisma.$transaction(async (tx) => {
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true, vendor: true } });
    if (po.status !== "APPROVED" && po.status !== "PARTIAL") throw new PurchaseError(po.status === "RECEIVED" ? "Everything on this order has already been received" : "This order is not approved");
    const grn = await tx.grn.create({ data: { number: await nextNo(tx, "seq_grn", "GRN"), poId, receivedById: who.id, receivedByName: who.name, note: note || null } });
    let rejectedAny = false;
    for (const e of entries) {
      const pl = po.lines.find((x) => x.id === e.poLineId); if (!pl) throw new PurchaseError("A line is not on this order");
      const acc = new Decimal(e.accepted || "0").toDecimalPlaces(3), rej = new Decimal(e.rejected || "0").toDecimalPlaces(3);
      if (acc.lt(0) || rej.lt(0) || !acc.isFinite() || !rej.isFinite()) throw new PurchaseError("Quantities cannot be negative");
      if (rej.gt(0) && !e.qualityNote?.trim()) throw new PurchaseError("Say what was wrong with the rejected goods");
      const left = dec(pl.qty).minus(dec(pl.receivedQty));
      if (acc.gt(left)) throw new PurchaseError(`Only ${left.toString()} more is expected on this line`);
      await tx.grnLine.create({ data: { grnId: grn.id, poLineId: pl.id, itemId: pl.itemId, acceptedQty: acc, rejectedQty: rej, qualityNote: e.qualityNote || null } });
      if (acc.gt(0)) {
        const item = await tx.item.findUniqueOrThrow({ where: { id: pl.itemId } });
        const before = await totalOnHand(tx, pl.itemId);
        // stock value uses a moving weighted-average cost
        const newCost = before.lte(0) ? dec(pl.unitPrice) : before.times(dec(item.cost)).plus(acc.times(dec(pl.unitPrice))).div(before.plus(acc)).toDecimalPlaces(2);
        await tx.item.update({ where: { id: item.id }, data: { cost: newCost } });
        await postLedger(tx, { itemId: pl.itemId, location: "WAREHOUSE", qty: acc, reason: "RECEIPT", refType: "Grn", refId: grn.id, note: `${grn.number} / ${po.number}`, byId: who.id });
        await tx.purchaseOrderLine.update({ where: { id: pl.id }, data: { receivedQty: dec(pl.receivedQty).plus(acc) } });
        await tx.itemPrice.create({ data: { itemId: pl.itemId, vendorId: po.vendorId, price: dec(pl.unitPrice), source: "GRN" } });
      }
      if (rej.gt(0)) rejectedAny = true;
    }
    const fresh = await tx.purchaseOrderLine.findMany({ where: { poId } });
    const done = fresh.every((l) => dec(l.receivedQty).gte(dec(l.qty)));
    await tx.purchaseOrder.update({ where: { id: poId }, data: { status: done ? "RECEIVED" : "PARTIAL" } });
    if (rejectedAny) await raiseAlert(tx, { type: "GOODS_REJECTED", severity: "LOW", title: `Goods rejected on ${grn.number} (${po.vendor.name})`, detail: "Part of a delivery was refused. Check with the vendor before paying the invoice.", entityType: "Grn", entityId: grn.id, dedupeKey: `grn-rej:${grn.id}`, ownerRole: "purchase_staff" });
    await audit(tx, who, { action: "purchase.grn", entity: "Grn", entityId: grn.id, newValue: { number: grn.number, po: po.number, lines: entries.length } });
    return grn;
  });
}

// ---------------------------------------------------------------- 5. issue to departments, against an approved request
export async function issueAgainstRequest(who: Who, requestId: string, lines: { lineId: string; qty: string }[]) {
  const entries = lines.filter((l) => new Decimal(l.qty || "0").gt(0));
  if (!entries.length) throw new PurchaseError("Enter the quantity to issue");
  return prisma.$transaction(async (tx) => {
    const mr = await tx.materialRequest.findUniqueOrThrow({ where: { id: requestId }, include: { lines: true } });
    if (mr.status !== "APPROVED" && mr.status !== "ORDERED") throw new PurchaseError("Stock is issued only against an approved request");
    for (const e of entries) {
      const l = mr.lines.find((x) => x.id === e.lineId); if (!l) throw new PurchaseError("That line is not on this request");
      const q = qty3(e.qty);
      const left = dec(l.qty).minus(dec(l.issuedQty));
      if (q.gt(left)) throw new PurchaseError(`Only ${left.toString()} more can be issued on this line`);
      const have = await onHand(tx, l.itemId, "WAREHOUSE");
      if (have.lt(q)) throw new PurchaseError(`Only ${have.toString()} in the store`);
      const item = await tx.item.findUniqueOrThrow({ where: { id: l.itemId } });
      await postLedger(tx, { itemId: l.itemId, location: "WAREHOUSE", qty: q.neg(), reason: "ISSUE", refType: "MaterialRequest", refId: mr.id, note: `${mr.number} to department`, byId: who.id });
      await tx.materialIssue.create({ data: { lineId: l.id, requestId: mr.id, itemId: l.itemId, qty: q, unitCost: dec(item.cost), departmentId: mr.departmentId, issuedById: who.id } });
      await tx.materialRequestLine.update({ where: { id: l.id }, data: { issuedQty: dec(l.issuedQty).plus(q) } });
    }
    const fresh = await tx.materialRequestLine.findMany({ where: { requestId } });
    if (fresh.every((l) => dec(l.issuedQty).gte(dec(l.qty)))) await tx.materialRequest.update({ where: { id: requestId }, data: { status: "CLOSED" } });
    await audit(tx, who, { action: "purchase.issue", entity: "MaterialRequest", entityId: requestId, newValue: { lines: entries.length } });
  });
}

export async function stockValue() {
  const items = await prisma.item.findMany({ where: { active: true }, include: { category: true } });
  const rows = [];
  let total = new Decimal(0);
  for (const i of items) { const q = await totalOnHand(prisma, i.id); const v = q.times(dec(i.cost)); total = total.plus(v); rows.push({ item: i, qty: q, value: v }); }
  return { rows, total };
}

// ---------------------------------------------------------------- 6. vendor invoice, matched with the order and goods received
export async function enterInvoice(who: Who, i: { vendorId: string; invoiceNo: string; invoiceDate: string; poId?: string; amount: string; taxAmount?: string; attachmentId?: string }) {
  if (!i.invoiceNo.trim()) throw new PurchaseError("Enter the vendor's invoice number");
  const amount = money(i.amount, "Invoice amount"); const tax = new Decimal(i.taxAmount || "0").toDecimalPlaces(2);
  if (!tax.isFinite() || tax.lt(0) || tax.gt(amount)) throw new PurchaseError("Tax cannot be negative or more than the invoice");
  const date = d(i.invoiceDate);
  const vendor = await prisma.vendor.findUniqueOrThrow({ where: { id: i.vendorId } });
  const same = await prisma.vendorInvoice.findUnique({ where: { vendorId_invoiceNo: { vendorId: i.vendorId, invoiceNo: i.invoiceNo.trim() } } });
  if (same) {
    await prisma.$transaction((tx) => raiseAlert(tx, { type: "DUPLICATE_INVOICE", severity: "MEDIUM", title: `Invoice ${same.invoiceNo} from ${vendor.name} was entered again`, detail: "Someone tried to enter an invoice that is already recorded.", entityType: "VendorInvoice", entityId: same.id, dedupeKey: `dup-inv-try:${same.id}:${todayStr()}`, ownerRole: "accountant" }));
    throw new PurchaseError(`Invoice ${same.invoiceNo} from ${vendor.name} is already entered`);
  }
  return prisma.$transaction(async (tx) => {
    const lookalike = await tx.vendorInvoice.findFirst({ where: { vendorId: i.vendorId, amount, invoiceDate: date, status: { not: "REJECTED" } } });
    let expected: Decimal | null = null, status: "MATCHED" | "MISMATCH" = "MISMATCH", note = "";
    if (!i.poId) note = "No purchase order given. Nothing is paid without an approved order.";
    else {
      const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: i.poId }, include: { lines: true } });
      if (po.vendorId !== i.vendorId) throw new PurchaseError("That order belongs to a different vendor");
      const grnLines = await tx.grnLine.findMany({ where: { grn: { poId: i.poId } } });
      const receivedValue = grnLines.reduce((a, g) => a.plus(dec(g.acceptedQty).times(dec(po.lines.find((l) => l.id === g.poLineId)!.unitPrice))), new Decimal(0));
      const invoicedNet = (await tx.vendorInvoice.findMany({ where: { poId: i.poId, status: { not: "REJECTED" } } })).reduce((a, v) => a.plus(dec(v.amount).minus(dec(v.taxAmount))), new Decimal(0));
      expected = receivedValue.minus(invoicedNet).toDecimalPlaces(2);
      const tol = new Decimal((await getSetting<number | null>("purchase.match_tolerance", tx)) ?? 0);
      const net = amount.minus(tax);
      if (receivedValue.isZero()) note = "No goods have been received against this order yet.";
      else if (net.minus(expected).abs().gt(tol)) note = `Invoice (before tax) is ₹${net.toFixed(2)} but the goods received and not yet invoiced come to ₹${expected.toFixed(2)}.`;
      else status = "MATCHED";
    }
    const inv = await tx.vendorInvoice.create({ data: { vendorId: i.vendorId, invoiceNo: i.invoiceNo.trim(), invoiceDate: date, poId: i.poId || null, amount, taxAmount: tax, status, matchNote: note || null, expectedAmount: expected, possibleDuplicateOfId: lookalike?.id ?? null, attachmentId: i.attachmentId || null, enteredById: who.id } });
    if (lookalike) await raiseAlert(tx, { type: "DUPLICATE_INVOICE", severity: "MEDIUM", title: `Invoice ${inv.invoiceNo} looks like ${lookalike.invoiceNo} (${vendor.name}, same date and amount)`, detail: "Payment is blocked until an accountant confirms it is not a duplicate.", entityType: "VendorInvoice", entityId: inv.id, dedupeKey: `dup-inv:${inv.id}`, ownerRole: "accountant" });
    if (status === "MISMATCH") await raiseAlert(tx, { type: "INVOICE_MISMATCH", severity: "MEDIUM", title: `Invoice ${inv.invoiceNo} (${vendor.name}) does not match the order and goods received`, detail: note, entityType: "VendorInvoice", entityId: inv.id, dedupeKey: `inv-mismatch:${inv.id}`, ownerRole: "accountant" });
    await audit(tx, who, { action: "purchase.invoice", entity: "VendorInvoice", entityId: inv.id, newValue: { no: inv.invoiceNo, amount: amount.toString(), status, duplicate: !!lookalike } });
    return inv;
  });
}

export async function clearDuplicate(who: Who, invoiceId: string, note: string) {
  if (!note.trim()) throw new PurchaseError("Say why this is not a duplicate");
  await prisma.$transaction(async (tx) => {
    const inv = await tx.vendorInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    if (!inv.possibleDuplicateOfId) throw new PurchaseError("This invoice is not flagged");
    await tx.vendorInvoice.update({ where: { id: invoiceId }, data: { duplicateClearedNote: note.trim() } });
    await audit(tx, who, { action: "purchase.invoice_dup_cleared", entity: "VendorInvoice", entityId: invoiceId, reason: note });
  });
}

// A mismatch can still be paid, but only when a senior person approves the exception.
export async function requestInvoiceException(user: SessionUser, invoiceId: string, reason: string) {
  const inv = await prisma.vendorInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
  if (inv.status !== "MISMATCH") throw new PurchaseError("Only a mismatched invoice needs this");
  return requestApproval(user, { actionType: "purchase.invoice_exception", reason, amount: dec(inv.amount), entityType: "VendorInvoice", entityId: invoiceId });
}

export async function invoicePaidAndPending(db: Tx | typeof prisma, invoiceId: string) {
  const r = await db.vendorPayment.aggregate({ _sum: { amount: true }, where: { invoiceId, status: { in: ["PENDING_APPROVAL", "PAID"] } } });
  return dec(r._sum.amount);
}

// ---------------------------------------------------------------- 7. vendor payment (blocked unless everything agrees)
export async function requestVendorPayment(user: SessionUser, invoiceId: string, p: { amount: string; method: "CASH" | "BANK" | "UPI" | "CHEQUE"; reference?: string }) {
  const amount = money(p.amount, "Payment");
  return prisma.$transaction(async (tx) => {
    const inv = await tx.vendorInvoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { vendor: true } });
    if (inv.status === "MISMATCH") throw new PurchaseError("Blocked: the invoice, order and goods received do not agree. " + (inv.matchNote ?? ""));
    if (inv.status === "ENTERED") throw new PurchaseError("The invoice has not been matched yet");
    if (inv.status === "PAID") throw new PurchaseError("This invoice is already fully paid");
    if (inv.status === "REJECTED") throw new PurchaseError("This invoice was rejected");
    if (inv.possibleDuplicateOfId && !inv.duplicateClearedNote) throw new PurchaseError("Blocked: this invoice may be a duplicate. An accountant must clear it first.");
    const committed = await invoicePaidAndPending(tx, invoiceId);
    if (committed.plus(amount).gt(dec(inv.amount))) throw new PurchaseError(`Only ₹${dec(inv.amount).minus(committed).toFixed(2)} of this invoice is left to pay`);
    if (p.method !== "CASH" && !p.reference?.trim()) throw new PurchaseError("Enter the bank / UPI / cheque reference");
    const vp = await tx.vendorPayment.create({ data: { number: await nextNo(tx, "seq_vpay", "VP"), vendorId: inv.vendorId, invoiceId, amount, method: p.method, reference: p.reference || null, requestedById: user.id } });
    const ar = await requestApproval(user, { actionType: "purchase.vendor_payment", reason: `Pay ${inv.vendor.name} invoice ${inv.invoiceNo}`, amount, entityType: "VendorPayment", entityId: vp.id }, tx);
    await tx.vendorPayment.update({ where: { id: vp.id }, data: { approvalRequestId: ar.id } });
    await audit(tx, user, { action: "purchase.payment_request", entity: "VendorPayment", entityId: vp.id, newValue: { amount: amount.toString(), invoice: inv.invoiceNo } });
    return vp;
  });
}

export async function vendorBalance(vendorId: string) {
  const inv = await prisma.vendorInvoice.findMany({ where: { vendorId, status: { not: "REJECTED" } } });
  const paid = await prisma.vendorPayment.aggregate({ _sum: { amount: true }, where: { vendorId, status: "PAID" } });
  const billed = inv.reduce((a, v) => a.plus(dec(v.amount)), new Decimal(0));
  return { billed, paid: dec(paid._sum.amount), owed: billed.minus(dec(paid._sum.amount)) };
}

export async function paymentsDue() {
  const invs = await prisma.vendorInvoice.findMany({ where: { status: "MATCHED" }, include: { vendor: true }, orderBy: { invoiceDate: "asc" } });
  const out = [];
  for (const v of invs) {
    const committed = await invoicePaidAndPending(prisma, v.id);
    const left = dec(v.amount).minus(committed);
    if (left.lte(0)) continue;
    const due = new Date(v.invoiceDate.getTime() + v.vendor.paymentTermsDays * 86400000);
    out.push({ invoice: v, left, dueDate: due, overdue: due < d(todayStr()) });
  }
  return out;
}

export async function priceHistory(itemId: string) {
  return prisma.itemPrice.findMany({ where: { itemId }, orderBy: { at: "desc" }, take: 30 });
}

// Where did it come from, who approved it, what did it cost, where did it go?
export async function traceItem(itemId: string) {
  const [receipts, issues] = await Promise.all([
    prisma.grnLine.findMany({ where: { itemId }, include: { grn: { include: { po: { include: { vendor: true, request: true } } } } }, orderBy: { id: "asc" } }),
    prisma.materialIssue.findMany({ where: { itemId }, orderBy: { at: "asc" } }),
  ]);
  return { receipts, issues };
}

// ---------------------------------------------------------------- approval results
export function registerPurchaseHandlers() {
  registerApprovalHandler("purchase.request", async (tx, r) => { if (r.entityType !== "MaterialRequest") return; await tx.materialRequest.update({ where: { id: r.entityId! }, data: { status: "APPROVED" } }); });
  registerClosedHandler("purchase.request", async (tx, r, o) => { if (r.entityType !== "MaterialRequest") return; await tx.materialRequest.update({ where: { id: r.entityId! }, data: { status: o === "REJECTED" ? "REJECTED" : "CANCELLED" } }); });
  registerApprovalHandler("purchase.order", async (tx, r) => {
    if (r.entityType !== "PurchaseOrder") return;
    const po = await tx.purchaseOrder.update({ where: { id: r.entityId! }, data: { status: "APPROVED" } });
    if (po.requestId) await tx.materialRequest.updateMany({ where: { id: po.requestId, status: "APPROVED" }, data: { status: "ORDERED" } });
  });
  registerClosedHandler("purchase.order", async (tx, r, o) => { if (r.entityType !== "PurchaseOrder") return; await tx.purchaseOrder.update({ where: { id: r.entityId! }, data: { status: o === "REJECTED" ? "REJECTED" : "CANCELLED" } }); });
  registerApprovalHandler("purchase.invoice_exception", async (tx, r) => {
    if (r.entityType !== "VendorInvoice") return;
    await tx.vendorInvoice.update({ where: { id: r.entityId! }, data: { status: "MATCHED", matchNote: "Mismatch accepted by approval request " + r.id } });
  });
  registerApprovalHandler("purchase.vendor_payment", async (tx, r) => {
    if (r.entityType !== "VendorPayment") return;
    const vp = await tx.vendorPayment.update({ where: { id: r.entityId! }, data: { status: "PAID", paidAt: new Date() } });
    const paid = await tx.vendorPayment.aggregate({ _sum: { amount: true }, where: { invoiceId: vp.invoiceId, status: "PAID" } });
    const inv = await tx.vendorInvoice.findUniqueOrThrow({ where: { id: vp.invoiceId } });
    if (dec(paid._sum.amount).gte(dec(inv.amount))) await tx.vendorInvoice.update({ where: { id: inv.id }, data: { status: "PAID" } });
  });
  registerClosedHandler("purchase.vendor_payment", async (tx, r, o) => { if (r.entityType !== "VendorPayment") return; await tx.vendorPayment.update({ where: { id: r.entityId! }, data: { status: o === "REJECTED" ? "REJECTED" : "CANCELLED" } }); });
}
registerPurchaseHandlers();
