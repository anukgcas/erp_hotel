"use server";
import { redirect } from "next/navigation";
import { prisma } from "@/core/db";
import { requirePermission } from "@/core/rbac";
import { getUser } from "@/lib/session";
import { guard, s, actor } from "@/lib/guard";
import { explainAlert, acceptAlert } from "@/core/alerts";
import { checkInternet } from "@/core/connectivity";
import { processOutbox } from "@/core/outbox";
import { saveAttachment } from "@/core/files";
import * as fo from "@/modules/frontoffice";
import * as ota from "@/modules/ota";
import * as hk from "@/modules/housekeeping";
import * as mt from "@/modules/maintenance";
import * as rest from "@/modules/restaurant";
import * as bar from "@/modules/bar";
import * as stock from "@/modules/stock";
import * as ov from "@/modules/oversight";
import "@/modules";

const u = async (perm: string) => requirePermission(await getUser(), perm);
const pay = (f: FormData, p = ""): fo.PayInput | null => {
  const amount = s(f, p + "amount"); if (!amount) return null;
  return { method: s(f, p + "method") as fo.PayInput["method"], amount, reference: s(f, p + "reference") || undefined };
};
const pays = (f: FormData) => [pay(f, ""), pay(f, "b_")].filter(Boolean) as fo.PayInput[];

// ============================================================ front office
export async function createBookingAction(f: FormData) {
  const me = await u("fo:book");
  return guard("/frontoffice", async () => {
    const roomIds = f.getAll("roomId").map(String).filter(Boolean);
    const { booking: b } = await fo.createBooking(actor(me), {
      guest: { id: s(f, "guestId") || undefined, name: s(f, "name"), phone: s(f, "phone") || undefined, idType: s(f, "idType") || undefined, idNumber: s(f, "idNumber") || undefined },
      source: s(f, "source") as any, corporateId: s(f, "corporateId") || null, checkIn: s(f, "checkIn"), checkOut: s(f, "checkOut"),
      roomTypeId: s(f, "roomTypeId") || undefined, roomIds: roomIds.length ? roomIds : undefined, roomCount: Number(s(f, "roomCount") || 1), adults: Number(s(f, "adults") || 1), notes: s(f, "notes") || undefined,
    });
    return { to: `/frontoffice/booking/${b.id}`, msg: `Booking ${b.ref} saved` };
  });
}
export async function changeDatesAction(f: FormData) {
  const me = await u("fo:book"); const id = s(f, "id");
  return guard(`/frontoffice/booking/${id}`, async () => { await fo.changeBookingDates(actor(me), id, s(f, "checkIn"), s(f, "checkOut")); return "Dates changed"; });
}
export async function cancelBookingAction(f: FormData) {
  const me = await u("fo:book"); const id = s(f, "id");
  return guard(`/frontoffice/booking/${id}`, async () => { await fo.cancelBooking(actor(me), id, s(f, "reason")); return "Booking cancelled"; });
}
export async function checkInAction(f: FormData) {
  const me = await u("fo:checkin"); const id = s(f, "id");
  return guard(`/frontoffice/booking/${id}`, async () => {
    const roomChanges = [...f.keys()].filter((k) => k.startsWith("room_")).map((k) => ({ bookingRoomId: k.slice(5), roomId: s(f, k) })).filter((x) => x.roomId);
    await fo.checkIn(actor(me), id, { idType: s(f, "idType") || undefined, idNumber: s(f, "idNumber") || undefined, roomChanges });
    return "Checked in";
  });
}
export async function checkOutAction(f: FormData) {
  const me = await u("fo:checkin"); const id = s(f, "id");
  return guard(`/frontoffice/booking/${id}`, async () => { await fo.checkOut(actor(me), id, pays(f)); return "Checked out. Bill closed."; });
}
export async function postChargeAction(f: FormData) {
  const me = await u("fo:checkin"); const id = s(f, "id");
  return guard(`/frontoffice/booking/${id}`, async () => { await fo.postCharge(actor(me), s(f, "folioId"), { kind: "EXTRA", description: s(f, "description"), amount: s(f, "amount"), taxKind: "extra" }); return "Charge added"; });
}
export async function takeAdvanceAction(f: FormData) {
  const me = await u("pay:take"); const id = s(f, "id");
  return guard(`/frontoffice/booking/${id}`, async () => { const p = pay(f); if (!p) throw new Error("Enter the amount"); await fo.takeAdvance(actor(me), s(f, "folioId"), p); return "Payment recorded"; });
}
export async function requestDiscountAction(f: FormData) {
  const me = await u("fo:checkin"); const id = s(f, "id");
  return guard(`/frontoffice/booking/${id}`, async () => { await fo.requestDiscount(me, s(f, "folioId"), s(f, "amount"), s(f, "reason"), s(f, "free") === "yes"); return "Sent for approval. Nothing changes on the bill until it is approved."; });
}
export async function requestRefundAction(f: FormData) {
  const me = await u("pay:take"); const id = s(f, "id");
  return guard(`/frontoffice/booking/${id}`, async () => { const p = pay(f); if (!p) throw new Error("Enter the amount"); await fo.requestRefund(me, s(f, "folioId"), p, s(f, "reason")); return "Refund sent for approval"; });
}
export async function requestVoidAction(f: FormData) {
  const me = await u("fo:checkin"); const id = s(f, "id");
  return guard(`/frontoffice/booking/${id}`, async () => { await fo.requestLineVoid(me, s(f, "lineId"), s(f, "reason")); return "Correction sent for approval"; });
}
export async function openShiftAction(f: FormData) {
  const me = await u("cash:shift");
  return guard("/shift", async () => { await fo.openShift(actor(me), s(f, "desk"), s(f, "float") || "0"); return "Shift opened"; });
}
export async function closeShiftAction(f: FormData) {
  const me = await u("cash:shift");
  return guard("/shift", async () => { const r = await fo.closeShift(actor(me), s(f, "id"), s(f, "counted"), s(f, "reason")); return r.variance.isZero() ? "Shift closed. Cash matches." : `Shift closed. Difference ₹${r.variance.toFixed(2)} recorded and flagged.`; });
}

// ============================================================ online bookings
export async function setInventoryAction(f: FormData) {
  const me = await u("ota:manage");
  return guard("/ota", async () => {
    await ota.setChannelInventory(actor(me), { channelId: s(f, "channelId"), roomTypeId: s(f, "roomTypeId"), from: s(f, "from"), to: s(f, "to"), rate: s(f, "rate") || null, closed: s(f, "closed") === "yes", maxOffer: s(f, "maxOffer") ? Number(s(f, "maxOffer")) : null });
    return "Saved. The change is queued for the travel website.";
  });
}
export async function pullOtaAction() {
  await u("ota:manage");
  return guard("/ota", async () => { const r: any = await ota.pullOtaBookings(); return `Checked for online bookings. ${typeof r === "object" ? JSON.stringify(r) : r ?? ""}`; });
}
export async function fullSyncAction() {
  const me = await u("ota:manage");
  return guard("/ota", async () => { await ota.queueFullSync(actor(me)); return "Everything queued to send to the travel websites."; });
}
export async function sendWaitingAction() {
  await u("ota:view");
  return guard("/ota", async () => { const r: any = await processOutbox(); return `Sent what could be sent. ${typeof r === "object" ? JSON.stringify(r) : ""}`; });
}
export async function checkNetNowAction() {
  await u("ota:view");
  return guard("/reconcile", async () => { const st = await checkInternet({ force: true }); return st.online ? "Internet is working." : "Internet is still down."; });
}
export async function reviewOutageAction(f: FormData) {
  const me = await u("reconcile:manage");
  return guard("/reconcile", async () => { await ov.markOutageReviewed(actor(me), s(f, "id"), s(f, "notes")); return "Marked as reviewed"; });
}

// ============================================================ alerts & checks
export async function explainAlertAction(f: FormData) {
  const me = await u("alerts:explain");
  return guard("/alerts", async () => { await explainAlert(me, s(f, "id"), s(f, "text")); return "Explanation recorded"; });
}
export async function acceptAlertAction(f: FormData) {
  const me = await u("alerts:accept");
  return guard("/alerts", async () => { await acceptAlert(me, s(f, "id")); return "Accepted"; });
}
export async function runChecksAction() {
  const me = await u("alerts:view");
  return guard("/alerts", async () => { await ov.runDailyChecks(actor(me)); return "Daily checks done. New findings are listed below."; });
}

// ============================================================ housekeeping & maintenance
export async function generateTasksAction() {
  const me = await u("hk:assign");
  return guard("/housekeeping", async () => { await hk.ensureTemplates(); const n = await hk.generateDailyTasks(actor(me)); return `${n} new cleaning tasks made`; });
}
export async function assignTaskAction(f: FormData) {
  const me = await u("hk:assign");
  return guard("/housekeeping", async () => { await hk.assignTask(actor(me), s(f, "id"), s(f, "assigneeId")); return "Assigned"; });
}
export async function startTaskAction(f: FormData) {
  const me = await u("hk:view");
  return guard(`/housekeeping/task/${s(f, "id")}`, async () => { await hk.startTask(actor(me), s(f, "id")); return "Started"; });
}
export async function tickAction(f: FormData) {
  const me = await u("hk:view"); const id = s(f, "id");
  return guard(`/housekeeping/task/${id}`, async () => { await hk.tickChecklist(actor(me), id, Number(s(f, "idx")), s(f, "done") === "yes"); });
}
export async function taskPhotoAction(f: FormData) {
  const me = await u("hk:view"); const id = s(f, "id");
  return guard(`/housekeeping/task/${id}`, async () => {
    const file = f.get("photo") as File | null; if (!file || !file.size) throw new Error("Choose or take a photo first");
    const a = await saveAttachment(actor(me), "HkTask", id, { type: file.type, size: file.size, bytes: async () => new Uint8Array(await file.arrayBuffer()) });
    await hk.attachChecklistPhoto(id, Number(s(f, "idx")), a.id); return "Photo added";
  });
}
export async function completeTaskAction(f: FormData) {
  const me = await u("hk:view"); const id = s(f, "id");
  return guard(`/housekeeping/task/${id}`, async () => { await hk.completeTask(actor(me), id); return "Done. Waiting for the supervisor to inspect."; });
}
export async function inspectTaskAction(f: FormData) {
  const me = await u("hk:inspect");
  return guard("/housekeeping", async () => { await hk.inspectTask(actor(me), s(f, "id"), s(f, "decision") === "pass", s(f, "note")); return "Inspection recorded"; });
}
export async function occupancyCountAction(f: FormData) {
  const me = await u("hk:count");
  return guard("/housekeeping/count", async () => {
    const rooms = await hk.countSheet();
    const r = await hk.submitOccupancyCount(actor(me), s(f, "date"), Number(s(f, "session") || 1), rooms.map((x) => ({ roomId: x.id, occupied: f.get("occ_" + x.id) === "yes" })));
    return `Count saved. ${JSON.stringify((r as any)?.mismatches?.length ?? "")} differences from the front desk are flagged.`.replace(/"/g, "");
  });
}
export async function linenAction(f: FormData) {
  const me = await u("hk:linen");
  return guard("/housekeeping", async () => { await hk.moveLinen(actor(me), s(f, "itemId"), s(f, "kind") as any, Number(s(f, "qty")), s(f, "note")); return "Linen movement recorded"; });
}
export async function reportFaultAction(f: FormData) {
  const me = await u("maint:report");
  return guard(s(f, "back") || "/maintenance", async () => {
    const t = await mt.createTicket(actor(me), { title: s(f, "title"), description: s(f, "description"), roomId: s(f, "roomId") || undefined, location: s(f, "location") || undefined, priority: (s(f, "priority") || "MEDIUM") as any, offSale: s(f, "offSale") === "yes" });
    return `Ticket ${t.number} created`;
  });
}
export async function assignTicketAction(f: FormData) {
  const me = await u("maint:manage");
  return guard("/maintenance", async () => { await mt.assignTicket(actor(me), s(f, "id"), s(f, "techId"), s(f, "targetAt") || undefined); return "Assigned"; });
}
export async function startWorkAction(f: FormData) {
  const me = await u("maint:work");
  return guard("/maintenance", async () => { await mt.startWork(actor(me), s(f, "id")); return "Work started"; });
}
export async function recordWorkAction(f: FormData) {
  const me = await u("maint:work");
  return guard("/maintenance", async () => { await mt.recordWork(me, s(f, "id"), { workDone: s(f, "workDone"), partsUsed: s(f, "partsUsed") || undefined, cost: s(f, "cost") || undefined }); return "Work recorded"; });
}
export async function confirmFixAction(f: FormData) {
  const me = await u("maint:report");
  return guard("/maintenance", async () => { await mt.confirmFix(me, s(f, "id"), { accept: s(f, "decision") === "ok", note: s(f, "note") }); return "Recorded"; });
}

// ============================================================ restaurant & bar
export async function staffOrderAction(f: FormData) {
  const me = await u("rest:order"); const outlet = s(f, "outlet") as "REST" | "BAR"; const back = outlet === "BAR" ? "/bar" : "/restaurant";
  return guard(`${back}?table=${s(f, "tableId")}`, async () => {
    const lines = [...f.keys()].filter((k) => k.startsWith("qty_")).map((k) => ({ menuItemId: k.slice(4), qty: Number(s(f, k)) })).filter((l) => l.qty > 0);
    if (!lines.length) throw new Error("Choose at least one item");
    const o = await rest.placeOrder(actor(me), { outlet, tableId: s(f, "tableId") || null, roomId: s(f, "roomId") || null, source: "STAFF", lines });
    await rest.confirmOrder(actor(me), o.id, { ageVerified: s(f, "age") === "yes" });
    return `Order ${o.number} sent to the ${outlet === "BAR" ? "bar" : "kitchen"}`;
  });
}
export async function confirmOrderAction(f: FormData) {
  const me = await u("rest:order");
  return guard(s(f, "back") || "/restaurant", async () => { await rest.confirmOrder(actor(me), s(f, "id"), { ageVerified: s(f, "age") === "yes" }); return "Order confirmed and sent"; });
}
export async function rejectPendingAction(f: FormData) {
  const me = await u("rest:order");
  return guard(s(f, "back") || "/restaurant", async () => { await rest.cancelPendingOrder(actor(me), s(f, "id"), s(f, "reason") || "Not confirmed by staff"); return "Order removed"; });
}
export async function orderStatusAction(f: FormData) {
  const me = await u("kds:view");
  return guard(s(f, "back") || "/kds/REST", async () => { await rest.setOrderStatus(actor(me), s(f, "id"), s(f, "to") as any); });
}
export async function cancelOrderRequestAction(f: FormData) {
  const me = await u("rest:order");
  return guard(s(f, "back") || "/restaurant", async () => { await rest.requestOrderCancel(me, s(f, "id"), s(f, "reason")); return "Cancellation sent for approval"; });
}
export async function requestBillAction(f: FormData) {
  const me = await u("rest:order");
  return guard(s(f, "back") || "/restaurant", async () => { await rest.requestBill(actor(me), s(f, "id")); return "Bill requested"; });
}
export async function settleBillAction(f: FormData) {
  const me = await u("pay:take"); const id = s(f, "id");
  return guard(`/restaurant/bill/${id}`, async () => { await rest.settleBill(actor(me), id, pays(f)); return "Bill settled"; });
}
export async function postToRoomAction(f: FormData) {
  const me = await u("rest:order"); const id = s(f, "id");
  return guard(`/restaurant/bill/${id}`, async () => { await rest.postBillToRoom(actor(me), id, s(f, "roomId")); return "Posted to the room bill"; });
}
export async function billDiscountAction(f: FormData) {
  const me = await u("rest:order"); const id = s(f, "id");
  return guard(`/restaurant/bill/${id}`, async () => { await rest.requestBillDiscount(me, id, s(f, "amount"), s(f, "reason")); return "Discount sent for approval"; });
}
export async function moveBillAction(f: FormData) {
  const me = await u("rest:order"); const id = s(f, "id");
  return guard(`/restaurant/bill/${id}`, async () => { await rest.moveBill(actor(me), id, s(f, "tableId")); return "Moved to the other table"; });
}
export async function mergeBillAction(f: FormData) {
  const me = await u("rest:order");
  return guard(`/restaurant/bill/${s(f, "intoId")}`, async () => { await rest.mergeBills(actor(me), s(f, "fromId"), s(f, "intoId")); return "Bills merged"; });
}
// guests ordering from their phone (no login): the staff must confirm before the kitchen sees it
export async function guestOrderAction(f: FormData) {
  const token = s(f, "token");
  let to = `/q/${token}`;
  try {
    const qr = await prisma.qrToken.findUnique({ where: { token } });
    if (!qr || !qr.active) throw new Error("This QR code is not active. Please ask the staff.");
    const lines = [...f.keys()].filter((k) => k.startsWith("qty_")).map((k) => ({ menuItemId: k.slice(4), qty: Math.min(20, Number(s(f, k))) })).filter((l) => l.qty > 0);
    if (!lines.length) throw new Error("Choose at least one item");
    let outlet: "REST" | "BAR" = "REST";
    if (qr.tableId) outlet = (await prisma.diningTable.findUniqueOrThrow({ where: { id: qr.tableId } })).outlet as any;
    const o = await rest.placeOrder(null, { outlet, tableId: qr.tableId, roomId: qr.roomId, source: "GUEST_QR", lines, guestNote: s(f, "note").slice(0, 200) });
    to += `?ok=${encodeURIComponent(`Thank you. Order ${o.number} sent. A staff member will confirm it shortly.`)}`;
  } catch (e: any) { to += `?err=${encodeURIComponent(e?.message ?? "Could not place the order")}`; }
  redirect(to);
}
export async function saveMenuItemAction(f: FormData) {
  await u("rest:manage");
  return guard("/menu", async () => {
    const data = { outlet: s(f, "outlet") as any, category: s(f, "category"), name: s(f, "name"), price: s(f, "price"), taxKind: s(f, "taxKind") || "food", isLiquor: s(f, "isLiquor") === "yes", stockItemId: s(f, "stockItemId") || null, pourMl: s(f, "pourMl") || null };
    if (!data.name || !/^\d+(\.\d{1,2})?$/.test(data.price)) throw new Error("Name and a price like 250 or 250.50 are needed");
    await prisma.menuItem.upsert({ where: { outlet_name: { outlet: data.outlet, name: data.name } }, create: data, update: data });
    return "Menu item saved";
  });
}
export async function toggleSoldOutAction(f: FormData) {
  await u("rest:order");
  return guard(s(f, "back") || "/menu", async () => { await prisma.menuItem.update({ where: { id: s(f, "id") }, data: { soldOut: s(f, "soldOut") === "yes" } }); });
}
export async function saveTableAction(f: FormData) {
  await u("rest:manage");
  return guard("/menu", async () => {
    const t = await prisma.diningTable.upsert({ where: { outlet_name: { outlet: s(f, "outlet") as any, name: s(f, "name") } }, create: { outlet: s(f, "outlet") as any, name: s(f, "name"), seats: Number(s(f, "seats") || 4), area: s(f, "area") || null, posX: Number(s(f, "posX") || 0), posY: Number(s(f, "posY") || 0) }, update: { seats: Number(s(f, "seats") || 4), area: s(f, "area") || null, posX: Number(s(f, "posX") || 0), posY: Number(s(f, "posY") || 0) } });
    await rest.ensureQr("TABLE", t.id); return "Table saved with its QR code";
  });
}

// bar day
const entries = (f: FormData, items: { id: string }[]): bar.CountEntry[] => items.map((i) => ({ itemId: i.id, sealedUnits: s(f, "sealed_" + i.id) || "0", openWeightsG: s(f, "open_" + i.id).split(/[ ,]+/).filter(Boolean) }));
export async function openBarDayAction(f: FormData) {
  const me = await u("bar:count");
  return guard("/bar", async () => { const items = await bar.trackedItems(); const r = await bar.openBarDay(actor(me), entries(f, items.map((x) => x.item))); return r.diffs.length ? `Bar day opened. ${r.diffs.length} item(s) differ from the books and are flagged.` : "Bar day opened. Counts match the books."; });
}
export async function closeBarDayAction(f: FormData) {
  const me = await u("bar:count");
  return guard("/bar", async () => { const items = await bar.trackedItems(); const r = await bar.closeBarDay(me, s(f, "id"), entries(f, items.map((x) => x.item))); return r.flagged.length ? `Bar day closed. ${r.flagged.length} item(s) have an unexplained difference and are flagged.` : "Bar day closed. Everything matches."; });
}
export async function barAdjustmentAction(f: FormData) {
  const me = await u("bar:operate");
  return guard("/bar", async () => { await bar.requestAdjustment(me, s(f, "kind") as any, s(f, "itemId"), s(f, "qty"), s(f, "reason")); return "Sent for approval. Stock changes only after it is approved."; });
}
export async function liquorSpecAction(f: FormData) {
  const me = await u("bar:supervise");
  return guard("/bar", async () => { await stock.setLiquorSpec(actor(me), s(f, "itemId"), s(f, "size"), s(f, "empty"), s(f, "density")); return "Bottle details saved"; });
}

// stock
export async function receiveStockAction(f: FormData) {
  const me = await u("stock:manage");
  return guard("/stock", async () => { await stock.receiveStock(actor(me), s(f, "itemId"), s(f, "location") as any, s(f, "qty"), s(f, "reason") as any, s(f, "note")); return "Stock added"; });
}
export async function sendTransferAction(f: FormData) {
  const me = await u("stock:transfer:send");
  return guard("/stock", async () => { await stock.sendTransfer(actor(me), [{ itemId: s(f, "itemId"), qty: s(f, "qty") }], s(f, "note")); return "Sent. The bar must confirm what it received."; });
}
export async function receiveTransferAction(f: FormData) {
  const me = await u("stock:transfer:receive");
  return guard("/stock", async () => {
    const t = await prisma.stockTransfer.findUniqueOrThrow({ where: { id: s(f, "id") }, include: { lines: true } });
    await stock.receiveTransfer(actor(me), t.id, t.lines.map((l) => ({ lineId: l.id, qty: s(f, "qty_" + l.id) || "0" })));
    return "Received";
  });
}
