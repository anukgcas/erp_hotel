import Decimal from "decimal.js";
import { randomBytes } from "node:crypto";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { nextNo } from "@/core/numbers";
import { getSetting } from "@/core/settings";
import { d, now, todayStr } from "@/core/dates";
import { requestApproval, registerApprovalHandler } from "@/core/approvals";
import type { SessionUser } from "@/core/auth";
import { taxOn } from "../tax";
import { postLedger } from "../stock";
import { recordPayment, postCharge, type PayInput } from "../frontoffice";

export class RestError extends Error {}
type Who = { id: string; name: string };
type OutletT = "REST" | "BAR";
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());

// ---------------------------------------------------------------- QR codes
export async function ensureQr(kind: "TABLE" | "ROOM", refId: string) {
  const where = kind === "TABLE" ? { tableId: refId, kind } : { roomId: refId, kind };
  const ex = await prisma.qrToken.findFirst({ where: { ...where, active: true } });
  if (ex) return ex;
  return prisma.qrToken.create({ data: { token: randomBytes(9).toString("base64url"), kind, tableId: kind === "TABLE" ? refId : null, roomId: kind === "ROOM" ? refId : null } });
}

// A room's guest can order only while that room is checked in.
export async function checkedInStayForRoom(db: Tx | typeof prisma, roomId: string) {
  const br = await db.bookingRoom.findFirst({ where: { roomId, active: true, booking: { status: "CHECKED_IN" } }, include: { booking: { include: { folio: true, guest: true } } } });
  return br?.booking ?? null;
}

// ---------------------------------------------------------------- liquor rules (all from admin settings)
function istMinutes(dt: Date) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(dt);
  return Number(p.find((x) => x.type === "hour")!.value) % 24 * 60 + Number(p.find((x) => x.type === "minute")!.value);
}
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export async function liquorBlock(db: Tx | typeof prisma, ageVerified: boolean): Promise<string | null> {
  const [start, end, dry, minAge] = await Promise.all([
    getSetting<string | null>("liquor.serving_start", db), getSetting<string | null>("liquor.serving_end", db),
    getSetting<string[] | null>("liquor.dry_days", db), getSetting<number | null>("liquor.min_age", db),
  ]);
  if (Array.isArray(dry) && dry.includes(todayStr())) return "Liquor cannot be served today (dry day).";
  if (start && end) {
    const m = istMinutes(now()), a = toMin(start), b = toMin(end);
    const inside = a <= b ? m >= a && m < b : m >= a || m < b; // a window can run past midnight
    if (!inside) return `Liquor is served only between ${start} and ${end}.`;
  }
  if (minAge && !ageVerified) return `Confirm the guest is at least ${minAge} years old (check ID) before serving liquor.`;
  return null;
}

// ---------------------------------------------------------------- orders
export type OrderInput = { outlet: OutletT; tableId?: string | null; roomId?: string | null; source: "STAFF" | "GUEST_QR"; lines: { menuItemId: string; qty: number; note?: string }[]; guestNote?: string };

export async function placeOrder(who: Who | null, input: OrderInput) {
  if (!input.lines.length) throw new RestError("Add at least one item");
  if (input.lines.length > 25 || input.lines.some((l) => !Number.isInteger(l.qty) || l.qty < 1 || l.qty > 20)) throw new RestError("Quantities must be whole numbers from 1 to 20");
  return prisma.$transaction(async (tx) => {
    if (input.roomId && !(await checkedInStayForRoom(tx, input.roomId))) throw new RestError("Room orders are accepted only while the room is checked in.");
    if (!input.roomId && input.tableId) {
      const t = await tx.diningTable.findUnique({ where: { id: input.tableId } });
      if (!t || !t.active) throw new RestError("This table is not available");
      if (t.outlet !== input.outlet) throw new RestError("This table belongs to a different outlet");
    }
    if (input.source === "GUEST_QR") {
      const waiting = await tx.order.count({ where: { status: "PENDING_CONFIRM", ...(input.roomId ? { roomId: input.roomId } : { tableId: input.tableId! }) } });
      if (waiting >= 3) throw new RestError("Your earlier orders are still waiting for the staff to confirm. Please wait a moment.");
    }
    let bill: { id: string } | null = null;
    if (!input.roomId) {
      bill = input.tableId ? await tx.bill.findFirst({ where: { tableId: input.tableId, status: "OPEN" } }) : null;
      if (!bill) bill = await tx.bill.create({ data: { number: await nextNo(tx, "seq_bill", "B"), outlet: input.outlet, tableId: input.tableId ?? null } });
    }
    const order = await tx.order.create({ data: { number: await nextNo(tx, "seq_order", "O"), outlet: input.outlet, billId: bill?.id, tableId: input.tableId ?? null, roomId: input.roomId ?? null, source: input.source, guestNote: input.guestNote?.slice(0, 200), createdById: who?.id } });
    for (const l of input.lines) {
      const m = await tx.menuItem.findUnique({ where: { id: l.menuItemId } });
      if (!m || !m.active) throw new RestError("An item is no longer on the menu");
      if (m.soldOut) throw new RestError(`${m.name} is sold out`);
      if (m.outlet !== input.outlet && !input.roomId) throw new RestError(`${m.name} is not served at this outlet`);
      const price = dec(m.price).times(l.qty);
      await tx.orderLine.create({ data: { orderId: order.id, menuItemId: m.id, name: m.name, qty: l.qty, unitPrice: m.price, taxAmount: await taxOn(m.taxKind, price, tx), note: l.note?.slice(0, 100) } });
    }
    await audit(tx, who, { action: "order.place", entity: "Order", entityId: order.id, newValue: { number: order.number, source: input.source, table: input.tableId, room: input.roomId, lines: input.lines.length } });
    return order;
  });
}

// Staff confirmation: liquor rules are checked here, stock is used up, room orders go onto the room bill.
export async function confirmOrder(who: Who, orderId: string, o: { ageVerified?: boolean } = {}) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } });
    if (order.status !== "PENDING_CONFIRM") throw new RestError("This order is already confirmed or cancelled");
    const items = await tx.menuItem.findMany({ where: { id: { in: order.lines.map((l) => l.menuItemId) } } });
    const byId = new Map(items.map((i) => [i.id, i]));
    if (items.some((i) => i.isLiquor)) {
      const block = await liquorBlock(tx, !!o.ageVerified);
      if (block) throw new RestError(block);
    }
    const tracked = order.lines.filter((l) => byId.get(l.menuItemId)?.stockItemId);
    if (tracked.length) {
      const day = await tx.barDay.findFirst({ where: { status: "OPEN" } });
      if (!day) throw new RestError("Open the bar day (opening stock check) before serving stocked drinks.");
    }
    for (const l of tracked) {
      const m = byId.get(l.menuItemId)!;
      await postLedger(tx, { itemId: m.stockItemId!, location: "BAR", qty: dec(m.pourMl ?? 1).times(l.qty).neg(), reason: "SALE", refType: "Order", refId: order.id, byId: who.id });
    }
    await tx.order.update({ where: { id: orderId }, data: { status: "RECEIVED", confirmedById: who.id, confirmedAt: new Date(), ageVerified: !!o.ageVerified } });
    if (order.roomId) await postOrderToRoom(tx, who, order.id);
    await audit(tx, who, { action: "order.confirm", entity: "Order", entityId: orderId, newValue: { number: order.number, ageVerified: !!o.ageVerified } });
  });
}

async function postOrderToRoom(tx: Tx, who: Who, orderId: string) {
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } });
  const stay = await checkedInStayForRoom(tx, order.roomId!);
  if (!stay?.folio) throw new RestError("Room is no longer checked in");
  const net = order.lines.reduce((a, l) => a.plus(dec(l.unitPrice).times(l.qty)), new Decimal(0));
  const tax = order.lines.reduce((a, l) => a.plus(dec(l.taxAmount)), new Decimal(0));
  const kind = order.outlet === "BAR" ? "BAR" : "FOOD";
  return postCharge(who, stay.folio.id, { kind, description: `${order.outlet === "BAR" ? "Bar" : "Restaurant"} order ${order.number}`, amount: net.toString(), taxAmount: tax.toString(), sourceType: "ORDER", sourceId: order.id }, tx);
}

export async function setOrderStatus(who: Who, orderId: string, to: "PREPARING" | "READY" | "SERVED") {
  const flow = { PREPARING: "RECEIVED", READY: "PREPARING", SERVED: "READY" } as const;
  await prisma.$transaction(async (tx) => {
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    if (o.status !== flow[to]) throw new RestError(`Order is ${o.status.toLowerCase().replace("_", " ")}; it cannot move to ${to.toLowerCase()} now`);
    await tx.order.update({ where: { id: orderId }, data: { status: to } });
    await audit(tx, who, { action: "order." + to.toLowerCase(), entity: "Order", entityId: orderId });
  });
}

// A guest's unconfirmed order can be dropped freely. A confirmed order needs approval (it is already on a bill).
export async function cancelPendingOrder(who: Who | null, orderId: string, reason: string) {
  await prisma.$transaction(async (tx) => {
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    if (o.status !== "PENDING_CONFIRM") throw new RestError("Only an unconfirmed order can be cancelled directly");
    await tx.order.update({ where: { id: orderId }, data: { status: "CANCELLED", cancelReason: reason || "Cancelled before confirmation" } });
    await audit(tx, who, { action: "order.cancel_pending", entity: "Order", entityId: orderId, reason });
  });
}
export async function requestOrderCancel(user: SessionUser, orderId: string, reason: string) {
  const o = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true, bill: true } });
  if (!["RECEIVED", "PREPARING", "READY", "SERVED"].includes(o.status)) throw new RestError("This order cannot be cancelled");
  if (o.bill && o.bill.status !== "OPEN") throw new RestError("The bill is already closed. Use a refund instead.");
  const amt = o.lines.reduce((a, l) => a.plus(dec(l.unitPrice).times(l.qty)), new Decimal(0));
  return requestApproval(user, { actionType: "billing.bill_cancel", reason, amount: amt, entityType: "Order", entityId: orderId });
}

// ---------------------------------------------------------------- bills
export async function billSummary(db: Tx | typeof prisma, billId: string) {
  const b = await db.bill.findUniqueOrThrow({ where: { id: billId }, include: { table: true, orders: { include: { lines: true }, orderBy: { createdAt: "asc" } }, payments: true, adjustments: true } });
  const live = b.orders.filter((o) => ["RECEIVED", "PREPARING", "READY", "SERVED"].includes(o.status));
  const net = live.flatMap((o) => o.lines).reduce((a, l) => a.plus(dec(l.unitPrice).times(l.qty)), new Decimal(0));
  const tax = live.flatMap((o) => o.lines).reduce((a, l) => a.plus(dec(l.taxAmount)), new Decimal(0));
  const adj = b.adjustments.reduce((a, x) => a.plus(dec(x.amount)), new Decimal(0));
  const total = net.plus(tax).plus(adj);
  const paid = b.payments.reduce((a, p) => (p.kind === "REFUND" ? a.minus(dec(p.amount)) : a.plus(dec(p.amount))), new Decimal(0));
  return { bill: b, net, tax, adjustments: adj, total, paid, due: total.minus(paid), unconfirmed: b.orders.filter((o) => o.status === "PENDING_CONFIRM").length };
}

export async function requestBill(who: Who, billId: string) {
  await prisma.bill.update({ where: { id: billId }, data: { billRequested: true } });
}

export async function settleBill(who: Who, billId: string, pays: PayInput[]) {
  return prisma.$transaction(async (tx) => {
    const s = await billSummary(tx, billId);
    if (s.bill.status !== "OPEN") throw new RestError("This bill is already closed");
    if (s.unconfirmed) throw new RestError("Confirm or cancel the waiting order(s) first");
    if (s.total.lte(0)) throw new RestError("There is nothing to bill");
    const sum = pays.reduce((a, p) => a.plus(new Decimal(p.amount || "0")), new Decimal(0));
    if (!sum.eq(s.due)) throw new RestError(`Payments add up to ₹${sum.toFixed(2)} but the bill is ₹${s.due.toFixed(2)}`);
    for (const p of pays) await recordPayment(tx, who, { billId, outlet: s.bill.outlet, kind: "SETTLEMENT", pay: p });
    await tx.bill.update({ where: { id: billId }, data: { status: "SETTLED", closedAt: new Date(), billRequested: false } });
    await audit(tx, who, { action: "bill.settle", entity: "Bill", entityId: billId, newValue: { number: s.bill.number, total: s.total.toString(), split: pays.length } });
    return s;
  });
}

// Add a bar/restaurant bill to a checked-in guest's room bill.
export async function postBillToRoom(who: Who, billId: string, roomId: string) {
  return prisma.$transaction(async (tx) => {
    const s = await billSummary(tx, billId);
    if (s.bill.status !== "OPEN") throw new RestError("This bill is already closed");
    if (s.unconfirmed) throw new RestError("Confirm or cancel the waiting order(s) first");
    if (s.total.lte(0)) throw new RestError("There is nothing to bill");
    const stay = await checkedInStayForRoom(tx, roomId);
    if (!stay?.folio) throw new RestError("That room is not checked in");
    await postCharge(who, stay.folio.id, { kind: s.bill.outlet === "BAR" ? "BAR" : "FOOD", description: `${s.bill.outlet === "BAR" ? "Bar" : "Restaurant"} bill ${s.bill.number}`, amount: s.net.plus(s.adjustments).toString(), taxAmount: s.tax.toString(), sourceType: "BILL", sourceId: billId }, tx);
    await tx.bill.update({ where: { id: billId }, data: { status: "ROOM_POSTED", closedAt: new Date() } });
    await audit(tx, who, { action: "bill.post_to_room", entity: "Bill", entityId: billId, newValue: { folio: stay.folio.number, total: s.total.toString() } });
  });
}

export async function requestBillDiscount(user: SessionUser, billId: string, amount: string, reason: string) {
  const a = new Decimal(amount);
  if (!a.isFinite() || a.lte(0)) throw new RestError("Discount must be more than zero");
  const s = await billSummary(prisma, billId);
  if (s.bill.status !== "OPEN") throw new RestError("This bill is already closed");
  if (a.gt(s.total)) throw new RestError("Discount is more than the bill");
  return requestApproval(user, { actionType: "billing.bill_change", reason, amount: a, entityType: "Bill", entityId: billId });
}

export async function moveBill(who: Who, billId: string, toTableId: string) {
  await prisma.$transaction(async (tx) => {
    const b = await tx.bill.findUniqueOrThrow({ where: { id: billId } });
    if (b.status !== "OPEN") throw new RestError("Only an open bill can be moved");
    if (await tx.bill.findFirst({ where: { tableId: toTableId, status: "OPEN" } })) throw new RestError("That table already has an open bill. Merge the bills instead.");
    const t = await tx.diningTable.findUniqueOrThrow({ where: { id: toTableId } });
    if (t.outlet !== b.outlet) throw new RestError("That table belongs to a different outlet");
    await tx.bill.update({ where: { id: billId }, data: { tableId: toTableId } });
    await tx.order.updateMany({ where: { billId }, data: { tableId: toTableId } });
    await audit(tx, who, { action: "bill.move", entity: "Bill", entityId: billId, oldValue: b.tableId, newValue: toTableId });
  });
}

export async function mergeBills(who: Who, fromBillId: string, intoBillId: string) {
  if (fromBillId === intoBillId) throw new RestError("Pick two different bills");
  await prisma.$transaction(async (tx) => {
    const [a, b] = await Promise.all([tx.bill.findUniqueOrThrow({ where: { id: fromBillId } }), tx.bill.findUniqueOrThrow({ where: { id: intoBillId } })]);
    if (a.status !== "OPEN" || b.status !== "OPEN") throw new RestError("Both bills must be open");
    if (a.outlet !== b.outlet) throw new RestError("Bills from different outlets cannot be merged");
    await tx.order.updateMany({ where: { billId: fromBillId }, data: { billId: intoBillId, tableId: b.tableId } });
    // The emptied bill stays on record, marked as merged. Nothing is deleted.
    await tx.bill.update({ where: { id: fromBillId }, data: { status: "MERGED", mergedIntoId: intoBillId, closedAt: new Date() } });
    await audit(tx, who, { action: "bill.merge", entity: "Bill", entityId: fromBillId, newValue: { into: b.number } });
  });
}

export function registerRestaurantHandlers() {
  // Approved cancellation of a confirmed order: the order is cancelled, its stock is put back, nothing is erased.
  registerApprovalHandler("billing.bill_cancel", async (tx, r) => {
    if (r.entityType !== "Order") return;
    const o = await tx.order.findUniqueOrThrow({ where: { id: r.entityId! }, include: { lines: true } });
    if (o.status === "CANCELLED") return;
    const items = await tx.menuItem.findMany({ where: { id: { in: o.lines.map((l) => l.menuItemId) } } });
    for (const l of o.lines) {
      const m = items.find((i) => i.id === l.menuItemId);
      if (m?.stockItemId) await postLedger(tx, { itemId: m.stockItemId, location: "BAR", qty: dec(m.pourMl ?? 1).times(l.qty), reason: "SALE_REVERSAL", refType: "Order", refId: o.id, note: "Approved cancellation " + r.id });
    }
    if (o.roomId) {
      const posted = await tx.folioLine.findFirst({ where: { sourceType: "ORDER", sourceId: o.id } });
      if (posted && !(await tx.folioLine.findUnique({ where: { reversesLineId: posted.id } }))) {
        await tx.folioLine.create({ data: { folioId: posted.folioId, kind: "ADJUSTMENT", description: `Reversal of: ${posted.description}`, amount: dec(posted.amount).neg(), taxAmount: dec(posted.taxAmount).neg(), serviceDate: d(todayStr()), reversesLineId: posted.id, sourceType: "APPROVAL", sourceId: r.id } });
      }
    }
    await tx.order.update({ where: { id: o.id }, data: { status: "CANCELLED", cancelReason: "Cancelled with approval " + r.id } });
    await audit(tx, null, { action: "order.cancelled_approved", entity: "Order", entityId: o.id, newValue: { approval: r.id } });
  });
  registerApprovalHandler("billing.bill_change", async (tx, r) => {
    if (r.entityType !== "Bill") return;
    const b = await tx.bill.findUniqueOrThrow({ where: { id: r.entityId! } });
    if (b.status !== "OPEN") throw new RestError("The bill is already closed");
    await tx.billAdjustment.create({ data: { billId: b.id, amount: r.amount!.neg(), reason: "Approved discount", requestId: r.id } });
    await audit(tx, null, { action: "bill.discount", entity: "Bill", entityId: b.id, newValue: { amount: r.amount!.toString(), approval: r.id } });
  });
}
registerRestaurantHandlers();

// ---------------------------------------------------------------- staff-side helpers
export async function tableStatuses(outlet: OutletT) {
  const tables = await prisma.diningTable.findMany({ where: { outlet, active: true }, orderBy: [{ posY: "asc" }, { posX: "asc" }, { name: "asc" }] });
  const open = await prisma.bill.findMany({ where: { outlet, status: "OPEN", tableId: { not: null } }, include: { orders: { select: { status: true } } } });
  return tables.map((t) => {
    const b = open.find((x) => x.tableId === t.id);
    const status = b?.billRequested ? "BILL" : b && b.orders.some((o) => o.status !== "CANCELLED") ? "OCCUPIED" : t.reserved ? "RESERVED" : "FREE";
    return { table: t, status, billId: b?.id ?? null };
  });
}
