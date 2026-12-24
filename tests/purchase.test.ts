import { describe, it, expect, beforeAll } from "vitest";
import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { decide } from "@/core/approvals";
import { setSetting } from "@/core/settings";
import { purchase as pu, stock } from "@/modules";
import { makeUser } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase();
let u: Record<string, any> = {};
let item: any, item2: any, vA: any, vB: any, dept: any;

async function approve(entityType: string, entityId: string, by = u.owner) {
  const r = await prisma.approvalRequest.findFirstOrThrow({ where: { entityType, entityId }, orderBy: { createdAt: "desc" } });
  return decide(by, r.id, "APPROVED", "ok");
}
async function approvedRequest(qty = "10") {
  const mr = await pu.raiseRequest(u.head, { departmentId: dept.id, reason: "Needed " + RUN, lines: [{ itemId: item.id, qty }, { itemId: item2.id, qty: "5" }] });
  await approve("MaterialRequest", mr.id);
  return mr;
}

beforeAll(async () => {
  u.head = await makeUser("pu_head", ["department_head"]);
  u.buyer = await makeUser("pu_buyer", ["purchase_staff"]);
  u.store = await makeUser("pu_store", ["store_keeper"]);
  u.acct = await makeUser("pu_acct", ["accountant"]);
  u.owner = await makeUser("pu_owner", ["owner"]);
  const cat = await prisma.itemCategory.create({ data: { code: "PU" + RUN, name: "t" } });
  const unit = await prisma.unit.upsert({ where: { code: "pcs" }, create: { code: "pcs", name: "Pieces" }, update: {} });
  item = await prisma.item.create({ data: { code: "PI1" + RUN, name: "Towel " + RUN, categoryId: cat.id, unitId: unit.id, cost: "0" } });
  item2 = await prisma.item.create({ data: { code: "PI2" + RUN, name: "Soap " + RUN, categoryId: cat.id, unitId: unit.id, cost: "0" } });
  vA = await pu.saveVendor(u.buyer, { code: "VA" + RUN, name: "Vendor A " + RUN, paymentTermsDays: 15 });
  vB = await pu.saveVendor(u.buyer, { code: "VB" + RUN, name: "Vendor B " + RUN });
  dept = await prisma.department.upsert({ where: { code: "PU" }, create: { code: "PU", name: "Purchase test" }, update: {} });
});

describe("purchase: request to payment", () => {
  let mr: any, qA: any, qB: any, po: any, grn: any, inv: any;

  it("nothing can be quoted until the request is approved; rejection ends it", async () => {
    mr = await pu.raiseRequest(u.head, { departmentId: dept.id, reason: "Towels " + RUN, lines: [{ itemId: item.id, qty: "10" }, { itemId: item2.id, qty: "5" }] });
    await expect(pu.recordQuotation(u.buyer, mr.id, vA.id, [{ itemId: item.id, unitPrice: "100" }])).rejects.toThrow(/approved/);
    const r = await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: mr.id } });
    await expect(decide(u.head, r.id, "APPROVED", "")).rejects.toThrow(); // not your own
    await decide(u.owner, r.id, "APPROVED", "ok");
    expect((await prisma.materialRequest.findUniqueOrThrow({ where: { id: mr.id } })).status).toBe("APPROVED");
    const mr2 = await pu.raiseRequest(u.head, { reason: "reject me", lines: [{ itemId: item.id, qty: "1" }] });
    const r2 = await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: mr2.id } });
    await decide(u.owner, r2.id, "REJECTED", "no");
    expect((await prisma.materialRequest.findUniqueOrThrow({ where: { id: mr2.id } })).status).toBe("REJECTED");
  });

  it("quotations are compared side by side; choosing a dearer one needs a reason", async () => {
    qA = await pu.recordQuotation(u.buyer, mr.id, vA.id, [{ itemId: item.id, unitPrice: "100" }, { itemId: item2.id, unitPrice: "20" }]);
    qB = await pu.recordQuotation(u.buyer, mr.id, vB.id, [{ itemId: item.id, unitPrice: "90" }, { itemId: item2.id, unitPrice: "25" }]);
    await expect(pu.recordQuotation(u.buyer, mr.id, vB.id, [{ itemId: item.id, unitPrice: "1" }])).rejects.toThrow(/already recorded/);
    const c = await pu.compareQuotations(mr.id);
    expect(c.totals.map((t) => t.total.toString()).sort()).toEqual(["1025", "1100"]); // B: 900+125, A: 1000+100
    expect(c.cheapestQuotationId).toBe(qB.id);
    await expect(pu.createPurchaseOrder(u.buyer, { quotationId: qA.id })).rejects.toThrow(/not the cheapest/);
    po = await pu.createPurchaseOrder(u.buyer, { quotationId: qA.id, notCheapestReason: "Faster delivery" });
    expect(po.status).toBe("PENDING_APPROVAL");
    expect(po.notCheapestReason).toBe("Faster delivery");
    await expect(pu.createPurchaseOrder(u.buyer, { quotationId: qA.id, notCheapestReason: "x" })).rejects.toThrow(/already exists/);
  });

  it("goods cannot be received before the order is approved, nor more than ordered", async () => {
    const lines = await prisma.purchaseOrderLine.findMany({ where: { poId: po.id } });
    await expect(pu.receiveGoods(u.store, po.id, [{ poLineId: lines[0].id, accepted: "1" }])).rejects.toThrow(/not approved/);
    await approve("PurchaseOrder", po.id);
    await expect(pu.receiveGoods(u.store, po.id, [{ poLineId: lines[0].id, accepted: "999" }])).rejects.toThrow(/more is expected/);
    await expect(pu.receiveGoods(u.store, po.id, [{ poLineId: lines[0].id, accepted: "1", rejected: "1" }])).rejects.toThrow(/wrong with the rejected/);
  });

  it("partial delivery: stock goes up by what was accepted, cost is averaged, rejected goods are flagged", async () => {
    const lines = await prisma.purchaseOrderLine.findMany({ where: { poId: po.id } });
    const l1 = lines.find((l) => l.itemId === item.id)!;
    grn = await pu.receiveGoods(u.store, po.id, [{ poLineId: l1.id, accepted: "8", rejected: "2", qualityNote: "torn" }]);
    expect((await stock.onHand(prisma, item.id, "WAREHOUSE")).toString()).toBe("8");
    expect((await prisma.item.findUniqueOrThrow({ where: { id: item.id } })).cost.toString()).toBe("100");
    expect((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status).toBe("PARTIAL");
    expect(await prisma.alert.count({ where: { type: "GOODS_REJECTED", entityId: grn.id } })).toBe(1);
    const l2 = lines.find((l) => l.itemId === item2.id)!;
    await pu.receiveGoods(u.store, po.id, [{ poLineId: l1.id, accepted: "2" }, { poLineId: l2.id, accepted: "5" }]);
    expect((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status).toBe("RECEIVED");
    await expect(pu.receiveGoods(u.store, po.id, [{ poLineId: l1.id, accepted: "1" }])).rejects.toThrow(/already been received/);
    expect((await pu.stockValue()).rows.find((r) => r.item.id === item.id)!.value.toString()).toBe("1000");
  });

  it("an invoice is matched against goods received; a mismatch blocks payment", async () => {
    // received value = 10*100 + 5*20 = 1100 before tax
    const bad = await pu.enterInvoice(u.acct, { vendorId: vA.id, invoiceNo: "BAD-" + RUN, invoiceDate: "2026-12-01", poId: po.id, amount: "1500", taxAmount: "0" });
    expect(bad.status).toBe("MISMATCH");
    await expect(pu.requestVendorPayment(u.acct, bad.id, { amount: "1500", method: "CASH" })).rejects.toThrow(/do not agree/);
    expect(await prisma.alert.count({ where: { type: "INVOICE_MISMATCH", entityId: bad.id } })).toBe(1);
    // the same invoice number again is refused
    await expect(pu.enterInvoice(u.acct, { vendorId: vA.id, invoiceNo: "BAD-" + RUN, invoiceDate: "2026-12-01", poId: po.id, amount: "1500" })).rejects.toThrow(/already entered/);
    // an exception needs approval
    await pu.requestInvoiceException(u.acct, bad.id, "Vendor billed freight; agreed by phone");
    await approve("VendorInvoice", bad.id);
    expect((await prisma.vendorInvoice.findUniqueOrThrow({ where: { id: bad.id } })).status).toBe("MATCHED");
  });

  it("a correct invoice (with tax) matches, is paid after approval, and the vendor balance follows", async () => {
    const po2mr = await approvedRequest("4");
    const q = await pu.recordQuotation(u.buyer, po2mr.id, vB.id, [{ itemId: item.id, unitPrice: "50" }, { itemId: item2.id, unitPrice: "10" }]);
    const po2 = await pu.createPurchaseOrder(u.buyer, { quotationId: q.id });
    await approve("PurchaseOrder", po2.id);
    const ls = await prisma.purchaseOrderLine.findMany({ where: { poId: po2.id } });
    await pu.receiveGoods(u.store, po2.id, ls.map((l) => ({ poLineId: l.id, accepted: l.qty.toString() })));
    // 4*50 + 5*10 = 250 net, tax 45 => 295
    inv = await pu.enterInvoice(u.acct, { vendorId: vB.id, invoiceNo: "OK-" + RUN, invoiceDate: "2026-12-02", poId: po2.id, amount: "295", taxAmount: "45" });
    expect(inv.status).toBe("MATCHED");
    // a second invoice for the same goods would double-bill and is caught
    const dbl = await pu.enterInvoice(u.acct, { vendorId: vB.id, invoiceNo: "DBL-" + RUN, invoiceDate: "2026-12-03", poId: po2.id, amount: "295", taxAmount: "45" });
    expect(dbl.status).toBe("MISMATCH");
    await expect(pu.requestVendorPayment(u.acct, inv.id, { amount: "300", method: "CASH" })).rejects.toThrow(/left to pay/);
    await expect(pu.requestVendorPayment(u.acct, inv.id, { amount: "295", method: "BANK" })).rejects.toThrow(/reference/);
    const vp = await pu.requestVendorPayment(u.acct, inv.id, { amount: "100", method: "BANK", reference: "UTR1" });
    expect((await pu.vendorBalance(vB.id)).paid.toString()).toBe("0"); // not paid until approved
    await expect(decide(u.acct, (await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: vp.id } })).id, "APPROVED", "")).rejects.toThrow();
    await approve("VendorPayment", vp.id);
    expect((await prisma.vendorPayment.findUniqueOrThrow({ where: { id: vp.id } })).status).toBe("PAID");
    const vp2 = await pu.requestVendorPayment(u.acct, inv.id, { amount: "195", method: "BANK", reference: "UTR2" });
    await approve("VendorPayment", vp2.id);
    expect((await prisma.vendorInvoice.findUniqueOrThrow({ where: { id: inv.id } })).status).toBe("PAID");
    expect((await pu.vendorBalance(vB.id)).paid.toString()).toBe("295");
  });

  it("an invoice that looks like an earlier one is flagged and payment is blocked until cleared", async () => {
    const a = await pu.enterInvoice(u.acct, { vendorId: vB.id, invoiceNo: "L1-" + RUN, invoiceDate: "2026-11-05", amount: "777" });
    const b = await pu.enterInvoice(u.acct, { vendorId: vB.id, invoiceNo: "L2-" + RUN, invoiceDate: "2026-11-05", amount: "777" });
    expect(b.possibleDuplicateOfId).toBe(a.id);
    expect(await prisma.alert.count({ where: { type: "DUPLICATE_INVOICE", entityId: b.id } })).toBe(1);
    await prisma.vendorInvoice.update({ where: { id: b.id }, data: { status: "MATCHED" } }); // pretend it matched
    await expect(pu.requestVendorPayment(u.acct, b.id, { amount: "777", method: "CASH" })).rejects.toThrow(/duplicate/);
    await pu.clearDuplicate(u.acct, b.id, "Different job, same price");
    await pu.requestVendorPayment(u.acct, b.id, { amount: "777", method: "CASH" });
  });

  it("stock is issued to a department only against an approved request, and traced", async () => {
    const mr3 = await approvedRequest("3");
    const l = await prisma.materialRequestLine.findMany({ where: { requestId: mr3.id } });
    const li = l.find((x) => x.itemId === item.id)!;
    await expect(pu.issueAgainstRequest(u.store, mr3.id, [{ lineId: li.id, qty: "4" }])).rejects.toThrow(/more can be issued/);
    await pu.issueAgainstRequest(u.store, mr3.id, [{ lineId: li.id, qty: "3" }]);
    const t = await pu.traceItem(item.id);
    expect(t.issues.some((i) => i.requestId === mr3.id && Number(i.unitCost) > 0 && Number(i.unitCost) < 100)).toBe(true);
    expect(t.receipts.length).toBeGreaterThan(0);
    const pending = await pu.raiseRequest(u.head, { reason: "x", lines: [{ itemId: item.id, qty: "1" }] });
    const pl = await prisma.materialRequestLine.findFirstOrThrow({ where: { requestId: pending.id } });
    await expect(pu.issueAgainstRequest(u.store, pending.id, [{ lineId: pl.id, qty: "1" }])).rejects.toThrow(/approved request/);
  });

  it("the ledger rows and GRNs cannot be changed afterwards", async () => {
    await expect(prisma.grn.update({ where: { id: grn.id }, data: { note: "edit" } })).rejects.toThrow();
    await expect(prisma.grnLine.deleteMany({ where: { grnId: grn.id } })).rejects.toThrow();
  });
});
