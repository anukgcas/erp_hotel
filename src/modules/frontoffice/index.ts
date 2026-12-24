import Decimal from "decimal.js";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { nextNo } from "@/core/numbers";
import { enqueue } from "@/core/outbox";
import { raiseAlert } from "@/core/alerts";
import { addDays, d, eachDate, iso, now, todayStr } from "@/core/dates";
import { requestApproval, registerApprovalHandler } from "@/core/approvals";
import type { SessionUser } from "@/core/auth";
import { adapters } from "@/adapters";
import { isOnline } from "@/core/connectivity";
import { taxOn } from "../tax";

export class FoError extends Error {}
export type Who = { id: string; name: string };
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());

// ---------------------------------------------------------------- availability & rates
export async function freeRooms(tx: Tx, from: Date, to: Date, typeId?: string) {
  const rooms = await tx.room.findMany({ where: { active: true, ...(typeId ? { typeId } : {}) }, include: { type: true }, orderBy: { number: "asc" } });
  const held = await tx.roomHold.findMany({ where: { active: true, startDate: { lt: to }, endDate: { gt: from }, roomId: { in: rooms.map((r) => r.id) } }, select: { roomId: true } });
  const busy = new Set(held.map((h) => h.roomId));
  return rooms.filter((r) => !busy.has(r.id));
}

export async function rateFor(tx: Tx, typeId: string, date: Date, corporateId?: string | null): Promise<Decimal> {
  const rows = await tx.ratePrice.findMany({ where: { roomTypeId: typeId, active: true, fromDate: { lte: date }, toDate: { gte: date } }, orderBy: { fromDate: "desc" } });
  const company = corporateId ? rows.find((r) => r.kind === "COMPANY" && r.corporateId === corporateId) : undefined;
  const season = rows.find((r) => r.kind === "SEASON");
  if (company) return dec(company.rate);
  if (season) return dec(season.rate);
  const t = await tx.roomType.findUniqueOrThrow({ where: { id: typeId } });
  return dec(t.baseRate);
}

async function nightRatesFor(tx: Tx, typeId: string, from: Date, to: Date, corporateId?: string | null) {
  const out: { date: string; rate: string }[] = [];
  for (const dt of eachDate(from, to)) out.push({ date: iso(dt), rate: (await rateFor(tx, typeId, dt, corporateId)).toFixed(2) });
  return out;
}

// ---------------------------------------------------------------- OTA hook (installed by the OTA module)
type AvailHook = (tx: Tx, typeIds: string[], from: Date, to: Date) => Promise<void>;
let availHook: AvailHook = async () => {};
export const setAvailabilityHook = (h: AvailHook) => { availHook = h; };

function conflict(e: unknown): never {
  const msg = String((e as any)?.message ?? e);
  if (msg.includes("room_hold_no_overlap") || msg.includes("exclusion constraint") || (e as any)?.meta?.code === "23P01") {
    throw new FoError("That room was just taken for those dates. Pick another room or dates.");
  }
  throw e as Error;
}

// ---------------------------------------------------------------- bookings
export type GuestInput = { id?: string; name: string; phone?: string; email?: string; idType?: string; idNumber?: string };
export type BookingInput = {
  guest: GuestInput; source: "DIRECT" | "WALK_IN" | "CORPORATE" | "OTA"; corporateId?: string | null;
  checkIn: string; checkOut: string; roomTypeId?: string; roomIds?: string[]; roomCount?: number; adults?: number; notes?: string;
  channelId?: string; externalRef?: string;
};

export async function findGuests(q: string) {
  const t = q.trim(); if (t.length < 3) return [];
  return prisma.guest.findMany({ where: { OR: [{ phone: { contains: t } }, { name: { contains: t, mode: "insensitive" } }] }, take: 20, orderBy: { createdAt: "desc" } });
}

export async function createBooking(who: Who, input: BookingInput) {
  const checkIn = d(input.checkIn), checkOut = d(input.checkOut);
  if (checkOut <= checkIn) throw new FoError("Check-out must be after check-in");
  if (input.source !== "OTA" && iso(checkIn) < todayStr()) throw new FoError("Check-in date is in the past");
  if (!input.guest.name.trim()) throw new FoError("Guest name is required");
  try {
    return await prisma.$transaction(async (tx) => {
      let guest = input.guest.id ? await tx.guest.findUnique({ where: { id: input.guest.id } }) : null;
      if (!guest && input.guest.phone) guest = await tx.guest.findFirst({ where: { phone: input.guest.phone.trim(), name: { equals: input.guest.name.trim(), mode: "insensitive" } } });
      if (!guest) {
        guest = await tx.guest.create({ data: { name: input.guest.name.trim(), phone: input.guest.phone?.trim() || null, email: input.guest.email?.trim() || null, idType: input.guest.idType || null, idNumber: input.guest.idNumber || null } });
        await audit(tx, who, { action: "guest.create", entity: "Guest", entityId: guest.id, newValue: { name: guest.name } });
      }
      if (input.source === "CORPORATE") {
        const c = input.corporateId ? await tx.corporateAccount.findUnique({ where: { id: input.corporateId } }) : null;
        if (!c || !c.active) throw new FoError("Pick an active corporate account");
      }
      let rooms: { id: string; typeId: string }[] = [];
      if (input.roomIds?.length) {
        const free = await freeRooms(tx, checkIn, checkOut);
        for (const id of input.roomIds) { const r = free.find((x) => x.id === id); if (!r) throw new FoError("A chosen room is not free for those dates"); rooms.push(r); }
      } else {
        if (!input.roomTypeId) throw new FoError("Pick a room type or room");
        const need = input.roomCount ?? 1;
        const free = await freeRooms(tx, checkIn, checkOut, input.roomTypeId);
        if (free.length < need) throw new FoError(`Only ${free.length} room(s) free of that type for those dates`);
        rooms = free.slice(0, need);
      }
      const ref = await nextNo(tx, "seq_booking", "BK");
      const booking = await tx.booking.create({ data: {
        ref, guestId: guest.id, source: input.source, channelId: input.channelId, externalRef: input.externalRef,
        corporateId: input.source === "CORPORATE" ? input.corporateId : null, checkIn, checkOut, adults: input.adults ?? 1, notes: input.notes, createdById: who.id,
      } });
      for (const r of rooms) {
        const nr = await nightRatesFor(tx, r.typeId, checkIn, checkOut, booking.corporateId);
        const br = await tx.bookingRoom.create({ data: { bookingId: booking.id, roomId: r.id, rate: nr[0].rate, nightRates: nr } });
        await tx.roomHold.create({ data: { roomId: r.id, startDate: checkIn, endDate: checkOut, kind: "BOOKING", bookingRoomId: br.id } });
      }
      const folio = await tx.folio.create({ data: { number: await nextNo(tx, "seq_folio", "F"), bookingId: booking.id, billToCorporateId: booking.corporateId } });
      await audit(tx, who, { action: "booking.create", entity: "Booking", entityId: booking.id, newValue: { ref, source: input.source, checkIn: input.checkIn, checkOut: input.checkOut, rooms: rooms.length } });
      await availHook(tx, [...new Set(rooms.map((r) => r.typeId))], checkIn, checkOut);
      if (guest.phone) await enqueue(tx, { kind: "WHATSAPP", target: guest.phone, payload: { template: "booking_confirmation", vars: { name: guest.name, ref, checkIn: input.checkIn, checkOut: input.checkOut } }, dedupeKey: `wa:confirm:${booking.id}` });
      return { booking, folio };
    });
  } catch (e) { return conflict(e); }
}

export async function changeBookingDates(who: Who, bookingId: string, newIn: string, newOut: string) {
  const a = d(newIn), b = d(newOut);
  if (b <= a) throw new FoError("Check-out must be after check-in");
  try {
    await prisma.$transaction(async (tx) => {
      const bk = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { rooms: { include: { room: true, hold: true } } } });
      if (bk.status !== "BOOKED" && bk.status !== "CHECKED_IN") throw new FoError("Only a booked or checked-in stay can be changed");
      if (bk.status === "CHECKED_IN" && iso(a) !== iso(bk.checkIn)) throw new FoError("A checked-in stay can only be extended or shortened at the end");
      if (bk.status === "CHECKED_IN" && iso(b) < iso(bk.checkOut) && iso(b) <= todayStr()) throw new FoError("Use checkout to end the stay early");
      for (const r of bk.rooms.filter((x) => x.active)) {
        if (!r.hold) continue;
        await tx.roomHold.update({ where: { id: r.hold.id }, data: { startDate: a, endDate: b } }); // the database refuses overlaps
        const nr = await nightRatesFor(tx, r.room.typeId, a, b, bk.corporateId);
        await tx.bookingRoom.update({ where: { id: r.id }, data: { rate: nr[0].rate, nightRates: nr } });
      }
      await tx.booking.update({ where: { id: bookingId }, data: { checkIn: a, checkOut: b } });
      await audit(tx, who, { action: "booking.change_dates", entity: "Booking", entityId: bookingId, oldValue: { checkIn: iso(bk.checkIn), checkOut: iso(bk.checkOut) }, newValue: { checkIn: newIn, checkOut: newOut } });
      await availHook(tx, [...new Set(bk.rooms.map((r) => r.room.typeId))], a < bk.checkIn ? a : bk.checkIn, b > bk.checkOut ? b : bk.checkOut);
    });
  } catch (e) { conflict(e); }
}

export async function cancelBooking(who: Who, bookingId: string, reason: string) {
  if (!reason.trim()) throw new FoError("A reason is required");
  await prisma.$transaction(async (tx) => {
    const bk = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { rooms: { include: { room: true } }, folio: true } });
    if (bk.status !== "BOOKED") throw new FoError("Only a booking that has not checked in can be cancelled");
    await tx.booking.update({ where: { id: bookingId }, data: { status: "CANCELLED", cancelReason: reason.trim(), cancelledAt: new Date(), cancelledById: who.id } });
    await tx.roomHold.updateMany({ where: { bookingRoom: { bookingId } }, data: { active: false } });
    // The booking and its bill stay on record. If an advance was taken, the bill stays open until the refund is approved.
    if (bk.folio) {
      const s = await folioSummary(tx, bk.folio.id);
      if (s.paid.isZero() && s.grand.isZero()) await tx.folio.update({ where: { id: bk.folio.id }, data: { status: "CLOSED", closedAt: new Date() } });
    }
    await audit(tx, who, { action: "booking.cancel", entity: "Booking", entityId: bookingId, reason });
    await availHook(tx, [...new Set(bk.rooms.map((r) => r.room.typeId))], bk.checkIn, bk.checkOut);
  });
}

// ---------------------------------------------------------------- guest bill
export async function folioSummary(db: Tx | typeof prisma, folioId: string) {
  const f = await db.folio.findUniqueOrThrow({ where: { id: folioId }, include: { lines: { orderBy: { createdAt: "asc" } }, payments: { orderBy: { createdAt: "asc" } }, booking: { include: { guest: true, rooms: { include: { room: true } } } } } });
  const charges = f.lines.reduce((a, l) => a.plus(dec(l.amount)), new Decimal(0));
  const tax = f.lines.reduce((a, l) => a.plus(dec(l.taxAmount)), new Decimal(0));
  const paid = f.payments.reduce((a, p) => (p.kind === "REFUND" ? a.minus(dec(p.amount)) : a.plus(dec(p.amount))), new Decimal(0));
  const grand = charges.plus(tax);
  return { folio: f, charges, tax, grand, paid, balance: grand.minus(paid) };
}

export async function postCharge(who: Who, folioId: string, c: { kind: "EXTRA" | "FOOD" | "BAR"; description: string; amount: string; taxKind?: string; taxAmount?: string; sourceType?: string; sourceId?: string }, db?: Tx) {
  const run = async (tx: Tx) => {
    const amount = new Decimal(c.amount);
    if (!amount.isFinite() || amount.lte(0)) throw new FoError("Amount must be more than zero");
    if (!c.description.trim()) throw new FoError("Describe the charge");
    const f = await tx.folio.findUniqueOrThrow({ where: { id: folioId }, include: { booking: true } });
    if (f.status !== "OPEN") throw new FoError("This bill is closed");
    if (f.booking.status !== "CHECKED_IN") throw new FoError("Charges can be added only while the guest is checked in");
    const taxAmount = c.taxAmount !== undefined ? new Decimal(c.taxAmount) : await taxOn(c.taxKind ?? (c.kind === "EXTRA" ? "extra" : c.kind.toLowerCase()), amount, tx);
    const line = await tx.folioLine.create({ data: { folioId, kind: c.kind, description: c.description.trim(), amount, taxAmount, serviceDate: d(todayStr()), sourceType: c.sourceType, sourceId: c.sourceId, createdById: who.id } });
    await audit(tx, who, { action: "folio.charge", entity: "Folio", entityId: folioId, newValue: { kind: c.kind, amount: amount.toString(), description: c.description } });
    return line;
  };
  return db ? run(db) : prisma.$transaction(run);
}

// ---------------------------------------------------------------- cash shifts and payments
export async function openShift(who: Who, desk: string, openingFloat: string) {
  const f = new Decimal(openingFloat || "0");
  if (!f.isFinite() || f.lt(0)) throw new FoError("Opening cash must be zero or more");
  try {
    return await prisma.$transaction(async (tx) => {
      const s = await tx.cashShift.create({ data: { desk, userId: who.id, userName: who.name, openingFloat: f } });
      await audit(tx, who, { action: "shift.open", entity: "CashShift", entityId: s.id, newValue: { desk, openingFloat: f.toString() } });
      return s;
    });
  } catch (e: any) {
    if (String(e?.message).includes("cash_shift_one_open_per_desk") || e?.code === "P2002") throw new FoError("A shift is already open at this desk. Close it first.");
    throw e;
  }
}
export const currentShift = (desk: string) => prisma.cashShift.findFirst({ where: { desk, status: "OPEN" } });

export async function shiftTotals(db: Tx | typeof prisma, shiftId: string) {
  const s = await db.cashShift.findUniqueOrThrow({ where: { id: shiftId } });
  const pays = await db.payment.findMany({ where: { shiftId } });
  const byMethod: Record<string, Decimal> = {};
  let cashIn = new Decimal(0), cashOut = new Decimal(0);
  for (const p of pays) {
    const signed = p.kind === "REFUND" ? dec(p.amount).neg() : dec(p.amount);
    byMethod[p.method] = (byMethod[p.method] ?? new Decimal(0)).plus(signed);
    if (p.method === "CASH") { if (p.kind === "REFUND") cashOut = cashOut.plus(dec(p.amount)); else cashIn = cashIn.plus(dec(p.amount)); }
  }
  return { shift: s, byMethod, cashIn, cashOut, expectedCash: dec(s.openingFloat).plus(cashIn).minus(cashOut), count: pays.length };
}

export async function closeShift(who: Who, shiftId: string, countedCash: string, reason?: string) {
  if (countedCash === "" || countedCash === undefined) throw new FoError("Count the cash and enter it before closing");
  const counted = new Decimal(countedCash);
  if (!counted.isFinite() || counted.lt(0)) throw new FoError("Counted cash must be zero or more");
  return prisma.$transaction(async (tx) => {
    const t = await shiftTotals(tx, shiftId);
    if (t.shift.status !== "OPEN") throw new FoError("This shift is already closed");
    const variance = counted.minus(t.expectedCash);
    if (!variance.isZero() && !reason?.trim()) throw new FoError(`Cash is ${variance.gt(0) ? "over" : "short"} by ₹${variance.abs().toFixed(2)}. Enter the reason to close.`);
    await tx.cashShift.update({ where: { id: shiftId }, data: { status: "CLOSED", closedAt: new Date(), expectedCash: t.expectedCash, countedCash: counted, variance, varianceReason: reason?.trim() || null } });
    await audit(tx, who, { action: "shift.close", entity: "CashShift", entityId: shiftId, newValue: { expected: t.expectedCash.toString(), counted: counted.toString(), variance: variance.toString() }, reason });
    if (!variance.isZero()) {
      await raiseAlert(tx, { type: "CASH_VARIANCE", severity: "HIGH", title: `Cash ${variance.gt(0) ? "excess" : "shortage"} of ₹${variance.abs().toFixed(2)} at ${t.shift.desk}`, detail: `Shift of ${t.shift.userName}. Expected ₹${t.expectedCash.toFixed(2)}, counted ₹${counted.toFixed(2)}. Reason given: ${reason}`, entityType: "CashShift", entityId: shiftId, dedupeKey: "shift:" + shiftId });
    }
    return { expected: t.expectedCash, counted, variance };
  });
}

const deskFor = (o: { folioId?: string; outlet?: "REST" | "BAR" }) => (o.folioId ? "FRONT_DESK" : o.outlet === "BAR" ? "BAR" : "REST");

export type PayInput = { method: "CASH" | "UPI" | "CARD" | "BANK"; amount: string; reference?: string; viaGateway?: boolean };

export async function recordPayment(tx: Tx, who: Who, o: { folioId?: string; billId?: string; outlet?: "REST" | "BAR"; kind: "ADVANCE" | "SETTLEMENT" | "REFUND"; pay: PayInput; note?: string }) {
  const amount = new Decimal(o.pay.amount);
  if (!amount.isFinite() || amount.lte(0)) throw new FoError("Payment amount must be more than zero");
  const shift = await tx.cashShift.findFirst({ where: { desk: deskFor(o), status: "OPEN" } });
  if (!shift) throw new FoError("Open a cash shift for this desk before taking payments");
  let gatewayRef: string | undefined;
  if (o.pay.viaGateway) {
    if (!(await isOnline())) throw new FoError("Online payment is unavailable while the internet is down. Take cash, or record the UPI/card slip number as the reference.");
    if (o.pay.method !== "UPI" && o.pay.method !== "CARD") throw new FoError("Only UPI or card can go through the payment gateway");
    const r = await adapters().gateway.charge({ amount: amount.toFixed(2), method: o.pay.method, reference: o.folioId ?? o.billId ?? "" });
    if (r.status !== "SUCCESS") throw new FoError("The payment was not successful");
    gatewayRef = r.ref;
  } else if ((o.pay.method === "UPI" || o.pay.method === "CARD" || o.pay.method === "BANK") && !o.pay.reference?.trim()) {
    throw new FoError(`Enter the ${o.pay.method} reference or slip number`);
  }
  const p = await tx.payment.create({ data: { receiptNo: await nextNo(tx, "seq_receipt", "R"), kind: o.kind, method: o.pay.method, amount, folioId: o.folioId, billId: o.billId, shiftId: shift.id, reference: o.pay.reference?.trim() || null, gatewayRef, note: o.note, createdById: who.id } });
  await audit(tx, who, { action: "payment.record", entity: "Payment", entityId: p.id, newValue: { receiptNo: p.receiptNo, kind: o.kind, method: o.pay.method, amount: amount.toString() } });
  return p;
}

export async function takeAdvance(who: Who, folioId: string, pay: PayInput) {
  return prisma.$transaction(async (tx) => {
    const f = await tx.folio.findUniqueOrThrow({ where: { id: folioId }, include: { booking: true } });
    if (f.status !== "OPEN") throw new FoError("This bill is closed");
    if (f.booking.status === "CANCELLED" || f.booking.status === "CHECKED_OUT") throw new FoError("This booking is not active");
    return recordPayment(tx, who, { folioId, kind: "ADVANCE", pay });
  });
}

export async function corporateOutstanding(db: Tx | typeof prisma, corporateId: string) {
  const r = await db.payment.aggregate({ _sum: { amount: true }, where: { method: "CREDIT", folio: { billToCorporateId: corporateId } } });
  const back = await db.corporateReceipt.aggregate({ _sum: { amount: true }, where: { corporateId } });
  return dec(r._sum.amount).minus(dec(back._sum.amount));
}

// ---------------------------------------------------------------- check-in / check-out
export async function checkIn(who: Who, bookingId: string, o: { idType?: string; idNumber?: string; roomChanges?: { bookingRoomId: string; roomId: string }[] }) {
  try {
    await prisma.$transaction(async (tx) => {
      const bk = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { guest: true, rooms: { include: { room: true, hold: true } } } });
      if (bk.status !== "BOOKED") throw new FoError("This booking is not waiting for check-in");
      if (iso(bk.checkIn) > todayStr()) throw new FoError(`Arrival is on ${iso(bk.checkIn)}`);
      const idType = o.idType || bk.guest.idType, idNumber = o.idNumber || bk.guest.idNumber;
      if (!idType || !idNumber) throw new FoError("Record the guest's ID proof (type and number) before check-in");
      await tx.guest.update({ where: { id: bk.guestId }, data: { idType, idNumber } });
      for (const br of bk.rooms.filter((x) => x.active)) {
        let roomId = br.roomId;
        const change = o.roomChanges?.find((c) => c.bookingRoomId === br.id);
        if (change && change.roomId !== br.roomId) {
          // Move the hold to the new room in place: the database re-checks for overlaps.
          await tx.roomHold.update({ where: { id: br.hold!.id }, data: { roomId: change.roomId } });
          await tx.bookingRoom.update({ where: { id: br.id }, data: { roomId: change.roomId } });
          await audit(tx, who, { action: "booking.change_room", entity: "Booking", entityId: bookingId, oldValue: br.room.number, newValue: change.roomId });
          roomId = change.roomId;
        }
        const room = await tx.room.findUniqueOrThrow({ where: { id: roomId } });
        if (room.hkStatus !== "READY") throw new FoError(`Room ${room.number} is not ready (housekeeping status: ${room.hkStatus.toLowerCase()}). Pick another room.`);
        const repair = await tx.roomHold.findFirst({ where: { roomId, kind: "REPAIR", active: true, startDate: { lte: d(todayStr()) }, endDate: { gt: d(todayStr()) } } });
        if (repair) throw new FoError(`Room ${room.number} is under repair`);
      }
      await tx.booking.update({ where: { id: bookingId }, data: { status: "CHECKED_IN", actualCheckIn: now() } });
      await audit(tx, who, { action: "booking.check_in", entity: "Booking", entityId: bookingId, newValue: { idType } });
    });
  } catch (e) { conflict(e); }
}

export async function projectedRoomLines(db: Tx | typeof prisma, bookingId: string, upTo: Date) {
  const bk = await db.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { rooms: { include: { room: true } } } });
  const out: { roomNumber: string; bookingRoomId: string; date: string; rate: Decimal }[] = [];
  for (const br of bk.rooms.filter((r) => r.active)) {
    const nr = br.nightRates as { date: string; rate: string }[];
    const nights = nr.filter((n) => d(n.date) < upTo);
    for (const n of nights.length ? nights : nr.slice(0, 1)) out.push({ roomNumber: br.room.number, bookingRoomId: br.id, date: n.date, rate: new Decimal(n.rate) }); // same-day checkout still bills one night
  }
  return out;
}

async function ensureCheckoutTask(tx: Tx, roomId: string, date: Date) {
  const ex = await tx.hkTask.findFirst({ where: { type: "CHECKOUT_CLEAN", roomId, date } });
  if (!ex) await tx.hkTask.create({ data: { type: "CHECKOUT_CLEAN", roomId, date } });
}

export async function checkOut(who: Who, bookingId: string, payments: PayInput[]) {
  return prisma.$transaction(async (tx) => {
    const bk = await tx.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { rooms: { include: { room: true, hold: true } }, folio: true } });
    if (bk.status !== "CHECKED_IN") throw new FoError("This guest is not checked in");
    const folio = bk.folio!;
    const today = d(todayStr());
    if (today > bk.checkOut) throw new FoError(`Planned check-out was ${iso(bk.checkOut)}. Extend the stay (change dates) first so the extra nights are billed.`);
    const upTo = today < bk.checkOut ? (today > bk.checkIn ? today : addDays(bk.checkIn, 1)) : bk.checkOut;
    // 1. Room charges for the nights actually stayed (once per room-night).
    for (const l of await projectedRoomLines(tx, bookingId, upTo)) {
      const sid = `${l.bookingRoomId}:${l.date}`;
      if (await tx.folioLine.findFirst({ where: { folioId: folio.id, sourceType: "ROOMNIGHT", sourceId: sid } })) continue;
      await tx.folioLine.create({ data: { folioId: folio.id, kind: "ROOM", description: `Room ${l.roomNumber} · night of ${l.date}`, amount: l.rate, taxAmount: await taxOn("room", l.rate, tx), serviceDate: d(l.date), sourceType: "ROOMNIGHT", sourceId: sid, createdById: who.id } });
    }
    // 2. Payments handed over now.
    for (const p of payments) await recordPayment(tx, who, { folioId: folio.id, kind: "SETTLEMENT", pay: p });
    let s = await folioSummary(tx, folio.id);
    // 3. Corporate guests are billed to their company, within its credit limit.
    if (s.balance.gt(0) && bk.corporateId) {
      const c = await tx.corporateAccount.findUniqueOrThrow({ where: { id: bk.corporateId } });
      const out = await corporateOutstanding(tx, c.id);
      if (out.plus(s.balance).gt(dec(c.creditLimit))) throw new FoError(`${c.name} would exceed its credit limit (limit ₹${dec(c.creditLimit).toFixed(2)}, owed ₹${out.toFixed(2)}, this bill ₹${s.balance.toFixed(2)}). Collect payment or ask a supervisor.`);
      const shift = await tx.cashShift.findFirst({ where: { desk: "FRONT_DESK", status: "OPEN" } });
      await tx.payment.create({ data: { receiptNo: await nextNo(tx, "seq_receipt", "R"), kind: "SETTLEMENT", method: "CREDIT", amount: s.balance, folioId: folio.id, shiftId: shift?.id ?? null, note: "Billed to " + c.name, createdById: who.id } });
      await audit(tx, who, { action: "folio.bill_to_company", entity: "Folio", entityId: folio.id, newValue: { corporate: c.name, amount: s.balance.toString() } });
      s = await folioSummary(tx, folio.id);
    }
    if (s.balance.gt(0)) throw new FoError(`Balance of ₹${s.balance.toFixed(2)} is still due. Collect payment to check out.`);
    if (s.balance.lt(0)) throw new FoError(`Advances exceed the bill by ₹${s.balance.abs().toFixed(2)}. Raise a refund request (needs approval), then check out.`);
    // 4. Close the bill, free the rooms, tell housekeeping.
    await tx.folio.update({ where: { id: folio.id }, data: { status: "CLOSED", closedAt: new Date() } });
    await tx.booking.update({ where: { id: bookingId }, data: { status: "CHECKED_OUT", actualCheckOut: now() } });
    await tx.roomHold.updateMany({ where: { bookingRoom: { bookingId } }, data: { active: false } });
    for (const br of bk.rooms.filter((r) => r.active)) {
      await tx.room.update({ where: { id: br.roomId }, data: { hkStatus: "DIRTY" } });
      await ensureCheckoutTask(tx, br.roomId, today);
    }
    await audit(tx, who, { action: "booking.check_out", entity: "Booking", entityId: bookingId, newValue: { total: s.grand.toString(), paid: s.paid.toString() } });
    await availHook(tx, [...new Set(bk.rooms.map((r) => r.room.typeId))], today, bk.checkOut);
    return s;
  });
}

// ---------------------------------------------------------------- approvals: discounts, voids, refunds
export async function requestDiscount(user: SessionUser, folioId: string, amount: string, reason: string, free = false) {
  const a = new Decimal(amount);
  if (!a.isFinite() || a.lte(0)) throw new FoError("Discount must be more than zero");
  return requestApproval(user, { actionType: free ? "frontoffice.free_room" : "frontoffice.room_discount", reason, amount: a, entityType: "Folio", entityId: folioId });
}
export async function requestLineVoid(user: SessionUser, lineId: string, reason: string) {
  const l = await prisma.folioLine.findUniqueOrThrow({ where: { id: lineId } });
  if (l.reversesLineId) throw new FoError("A reversal cannot itself be reversed");
  if (await prisma.folioLine.findUnique({ where: { reversesLineId: lineId } })) throw new FoError("This line was already reversed");
  return requestApproval(user, { actionType: "billing.bill_change", reason, amount: dec(l.amount).abs(), entityType: "FolioLine", entityId: lineId });
}
export async function requestRefund(user: SessionUser, folioId: string, pay: PayInput, reason: string) {
  const a = new Decimal(pay.amount);
  if (!a.isFinite() || a.lte(0)) throw new FoError("Refund must be more than zero");
  const s = await folioSummary(prisma, folioId);
  if (a.gt(s.paid)) throw new FoError("Refund is more than the guest has paid");
  return requestApproval(user, { actionType: "frontoffice.refund", reason, amount: a, entityType: "Folio", entityId: folioId, payload: { pay } });
}

type Req = { id: string; actionType: string; entityType?: string | null; entityId: string | null; amount: Decimal | null; payload: unknown };
export function registerFrontOfficeHandlers() {
  const discount = async (tx: Tx, r: Req) => {
    if (r.entityType !== "Folio") return;
    const f = await tx.folio.findUniqueOrThrow({ where: { id: r.entityId! } });
    if (f.status !== "OPEN") throw new FoError("The bill is already closed");
    const amt = r.amount!;
    const tax = await taxOn("room", amt.neg(), tx);
    await tx.folioLine.create({ data: { folioId: f.id, kind: "DISCOUNT", description: r.actionType.endsWith("free_room") ? "Complimentary room (approved)" : "Discount (approved)", amount: amt.neg(), taxAmount: tax, serviceDate: d(todayStr()), sourceType: "APPROVAL", sourceId: r.id } });
    await audit(tx, null, { action: "folio.discount", entity: "Folio", entityId: f.id, newValue: { amount: amt.toString(), approval: r.id } });
  };
  registerApprovalHandler("frontoffice.room_discount", discount);
  registerApprovalHandler("frontoffice.free_room", discount);
  registerApprovalHandler("billing.bill_change", async (tx, r) => {
    if ((r as Req & { entityType?: string | null }).entityType !== "FolioLine") return;
    const l = await tx.folioLine.findUniqueOrThrow({ where: { id: r.entityId! } });
    await tx.folioLine.create({ data: { folioId: l.folioId, kind: l.kind === "DISCOUNT" ? "DISCOUNT" : "ADJUSTMENT", description: `Reversal of: ${l.description}`, amount: dec(l.amount).neg(), taxAmount: dec(l.taxAmount).neg(), serviceDate: d(todayStr()), reversesLineId: l.id, sourceType: "APPROVAL", sourceId: r.id } });
    await audit(tx, null, { action: "folio.line_reversed", entity: "FolioLine", entityId: l.id, newValue: { approval: r.id } });
  });
  registerApprovalHandler("frontoffice.refund", async (tx, r) => {
    if (r.entityType !== "Folio") return;
    const pay = (r.payload as { pay: PayInput }).pay;
    await recordPayment(tx, { id: "approval", name: "Approved refund" }, { folioId: r.entityId!, kind: "REFUND", pay, note: "Refund approved " + r.id });
  });
}
registerFrontOfficeHandlers();
