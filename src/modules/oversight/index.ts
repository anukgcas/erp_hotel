import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { audit } from "@/core/audit";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { addDays, d, iso, todayStr } from "@/core/dates";
import { checkStaleChannels } from "../ota";
import { lowStock } from "../stock";

const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());
type Who = { id: string; name: string } | null;

// ======================================================================= daily checks
// Fixed rules (no AI). Each finding becomes an alert that stays open until someone explains it and a senior person accepts.
export async function runDailyChecks(who: Who, dateStr = todayStr()) {
  const today = d(dateStr);
  const found: string[] = [];
  const raise = async (a: Parameters<typeof raiseAlert>[1]) => { await prisma.$transaction((tx) => raiseAlert(tx, a)); found.push(a.title); };

  // 1. Every checked-in stay must have an open bill.
  for (const b of await prisma.booking.findMany({ where: { status: "CHECKED_IN" }, include: { folio: true, guest: true, rooms: { include: { room: true } } } })) {
    if (!b.folio || b.folio.status !== "OPEN") await raise({ type: "STAY_NO_BILL", severity: "HIGH", title: `Booking ${b.ref} (${b.guest.name}) is checked in but has no open bill`, detail: `Rooms: ${b.rooms.map((r) => r.room.number).join(", ")}`, entityType: "Booking", entityId: b.id, dedupeKey: `nobill:${b.id}:${dateStr}` });
    // 2. Odd timings: still in the house after the planned check-out.
    if (b.checkOut < today) await raise({ type: "OVERSTAY", severity: "MEDIUM", title: `${b.guest.name} (${b.ref}) is past the planned check-out of ${iso(b.checkOut)}`, detail: "Extra nights may not be billed.", entityType: "Booking", entityId: b.id, dedupeKey: `overstay:${b.id}:${dateStr}` });
  }
  // ... and arrivals that never checked in.
  for (const b of await prisma.booking.findMany({ where: { status: "BOOKED", checkIn: { lt: today } }, include: { guest: true } }))
    await raise({ type: "NO_SHOW", severity: "LOW", title: `${b.guest.name} (${b.ref}) was due on ${iso(b.checkIn)} and has not checked in`, detail: "Rooms are still held. Cancel as a no-show or check in.", entityType: "Booking", entityId: b.id, dedupeKey: `noshow:${b.id}:${dateStr}` });

  // 3. Advances not adjusted: cancelled bookings whose bill still holds money.
  for (const f of await prisma.folio.findMany({ where: { status: "OPEN", booking: { status: "CANCELLED" } }, include: { booking: true } })) {
    const p = await prisma.payment.aggregate({ _sum: { amount: true }, where: { folioId: f.id, kind: { in: ["ADVANCE", "SETTLEMENT"] } } });
    const r = await prisma.payment.aggregate({ _sum: { amount: true }, where: { folioId: f.id, kind: "REFUND" } });
    const held = dec(p._sum.amount).minus(dec(r._sum.amount));
    if (held.gt(0)) await raise({ type: "ADVANCE_UNADJUSTED", severity: "HIGH", title: `Booking ${f.booking.ref} is cancelled but ₹${held.toFixed(2)} of advance has not been refunded or adjusted`, entityType: "Folio", entityId: f.id, dedupeKey: `adv:${f.id}:${dateStr}` });
  }

  // 4. Money removed after billing: any reversals today.
  const reversals = await prisma.folioLine.count({ where: { reversesLineId: { not: null }, createdAt: { gte: new Date(dateStr + "T00:00:00+05:30"), lt: new Date(iso(addDays(today, 1)) + "T00:00:00+05:30") } } });
  if (reversals) await raise({ type: "BILL_REVERSALS", severity: "MEDIUM", title: `${reversals} bill line(s) were reversed on ${dateStr}`, detail: "All were approved, but review them for patterns.", dedupeKey: `reversals:${dateStr}` });

  // 5. Unusual discounts, when the owner has set a threshold.
  const pct = await getSetting<number | null>("checks.discount_alert_pct");
  if (pct) {
    for (const f of await prisma.folio.findMany({ where: { lines: { some: { kind: "DISCOUNT", createdAt: { gte: new Date(dateStr + "T00:00:00+05:30") } } } }, include: { lines: true, booking: true } })) {
      const room = f.lines.filter((l) => l.kind === "ROOM").reduce((a, l) => a.plus(dec(l.amount)), new Decimal(0));
      const disc = f.lines.filter((l) => l.kind === "DISCOUNT" && !l.reversesLineId).reduce((a, l) => a.plus(dec(l.amount).abs()), new Decimal(0));
      if (room.gt(0) && disc.div(room).times(100).gt(pct)) await raise({ type: "BIG_DISCOUNT", severity: "MEDIUM", title: `Booking ${f.booking.ref}: discount of ₹${disc.toFixed(2)} is over ${pct}% of the room charges`, entityType: "Folio", entityId: f.id, dedupeKey: `disc:${f.id}` });
    }
  }

  // 6. Housekeeping has not counted rooms today.
  if (!(await prisma.hkOccupancyCount.findFirst({ where: { date: today } }))) await raise({ type: "HK_NO_COUNT", severity: "LOW", title: `Housekeeping has not done the occupancy count for ${dateStr}`, dedupeKey: `hknocount:${dateStr}` });

  // 7. Cash shifts left open too long, and a bar day left open from a previous date.
  for (const s of await prisma.cashShift.findMany({ where: { status: "OPEN", openedAt: { lt: new Date(Date.now() - 24 * 3600_000) } } }))
    await raise({ type: "SHIFT_OPEN_TOO_LONG", severity: "MEDIUM", title: `The ${s.desk} cash shift of ${s.userName} has been open for over 24 hours`, entityType: "CashShift", entityId: s.id, dedupeKey: `shiftlong:${s.id}:${dateStr}` });
  for (const b of await prisma.barDay.findMany({ where: { status: "OPEN", date: { lt: today } } }))
    await raise({ type: "BAR_DAY_OPEN", severity: "HIGH", title: `The bar day of ${iso(b.date)} was never closed`, entityType: "BarDay", entityId: b.id, dedupeKey: `bardayopen:${b.id}:${dateStr}` });

  // 8. Stock sent from the warehouse but not confirmed by the bar.
  for (const t of await prisma.stockTransfer.findMany({ where: { status: "SENT", sentAt: { lt: new Date(Date.now() - 12 * 3600_000) } } }))
    await raise({ type: "TRANSFER_UNCONFIRMED", severity: "HIGH", title: `Transfer ${t.number} was sent over 12 hours ago and the bar has not confirmed it`, entityType: "StockTransfer", entityId: t.id, dedupeKey: `trunconf:${t.id}` });

  // 9. Repairs past their target time (escalated to a senior person).
  for (const t of await prisma.ticket.findMany({ where: { status: { in: ["OPEN", "ASSIGNED", "IN_PROGRESS"] }, targetAt: { lt: new Date() } } }))
    await raise({ type: "TICKET_OVERDUE", severity: "MEDIUM", title: `Repair ${t.number} "${t.title}" is past its target time`, entityType: "Ticket", entityId: t.id, dedupeKey: `tkover:${t.id}:${dateStr}`, ownerRole: "maintenance_incharge" });

  // 10. Low stock.
  for (const l of await lowStock()) await raise({ type: "LOW_STOCK", severity: "LOW", title: `${l.item.name} is low: ${l.qty.toString()} ${l.item.unit.code} left (reorder at ${l.item.reorderLevel.toString()})`, entityType: "Item", entityId: l.item.id, dedupeKey: `low:${l.item.id}:${dateStr}`, ownerRole: "store_keeper" });

  // 11. Travel websites not receiving updates.
  const stale = await checkStaleChannels();
  if (stale) found.push(`${stale} travel website(s) not updating`);

  await prisma.$transaction((tx) => audit(tx, who, { action: "checks.run", entity: "Checks", entityId: dateStr, newValue: { findings: found.length } }));
  return found;
}

// ======================================================================= what to reconcile after an internet outage
export async function outageReport(outageId: string) {
  const o = await prisma.outage.findUniqueOrThrow({ where: { id: outageId } });
  const from = o.startedAt, to = o.endedAt ?? new Date();
  const [pendingOta, failedOta, pendingWa, bookingsMade, bookingChanges, rateChanges, otaConflicts, otaIncoming] = await Promise.all([
    prisma.outbox.groupBy({ by: ["target"], where: { kind: "OTA_PUSH", status: "PENDING" }, _count: true }),
    prisma.outbox.count({ where: { kind: "OTA_PUSH", status: "FAILED" } }),
    prisma.outbox.count({ where: { kind: "WHATSAPP", status: "PENDING" } }),
    prisma.booking.findMany({ where: { createdAt: { gte: from, lte: to }, source: { not: "OTA" } }, include: { guest: true, rooms: { include: { room: true } } }, orderBy: { createdAt: "asc" } }),
    prisma.activityLog.findMany({ where: { at: { gte: from, lte: to }, action: { in: ["booking.cancel", "booking.change_dates", "booking.check_out", "booking.check_in"] } }, orderBy: { id: "asc" } }),
    prisma.channelRateChange.findMany({ where: { at: { gte: from, lte: to } }, orderBy: { id: "asc" } }),
    prisma.alert.findMany({ where: { type: "OTA_CONFLICT", createdAt: { gte: from } } }),
    prisma.mockExternal.count({ where: { system: "ota", direction: "IN", consumed: false } }),
  ]);
  const channels = await prisma.channel.findMany();
  const chName = (code: string | null) => channels.find((c) => c.code === code)?.name ?? code ?? "?";
  return {
    outage: o, ongoing: !o.endedAt,
    pendingOta: pendingOta.map((p) => ({ channel: chName(p.target), count: p._count })), failedOta, pendingWhatsApp: pendingWa,
    bookingsMade, bookingChanges, rateChanges, otaConflicts, otaWaitingToBePulled: otaIncoming,
    checklist: [
      "Open each travel website's extranet and compare the rooms and prices shown with the room calendar for the dates listed below.",
      "Any booking made at the desk during the outage could also have been sold on a website: check for a double sale on those dates.",
      "Pull online bookings now (Online Booking > Pull bookings) and look at any alert about a booking that could not be placed.",
      "Confirm the queued WhatsApp messages went out, or call guests whose confirmation is still waiting.",
      "Online payments (UPI/card through the gateway) were unavailable; make sure each slip reference taken manually is entered on the bill.",
    ],
  };
}

export async function markOutageReviewed(who: { id: string; name: string }, outageId: string, notes: string) {
  await prisma.$transaction(async (tx) => {
    const o = await tx.outage.findUniqueOrThrow({ where: { id: outageId } });
    if (!o.endedAt) throw new Error("The internet is still down. Review after it is back.");
    await tx.outage.update({ where: { id: outageId }, data: { reviewedAt: new Date(), reviewedById: who.id, notes } });
    await audit(tx, who, { action: "outage.reviewed", entity: "Outage", entityId: outageId, reason: notes });
  });
}

// ======================================================================= daily sales and occupancy report
export async function dailyReport(dateStr: string) {
  const date = d(dateStr);
  const start = new Date(dateStr + "T00:00:00+05:30"), end = new Date(iso(addDays(date, 1)) + "T00:00:00+05:30");
  const totalRooms = await prisma.room.count({ where: { active: true } });
  // Rooms in use that night: stays that were checked in (or already out) and cover the date.
  const brs = await prisma.bookingRoom.findMany({ where: { active: true, booking: { status: { in: ["CHECKED_IN", "CHECKED_OUT"] }, checkIn: { lte: date }, checkOut: { gt: date } } }, select: { nightRates: true } });
  const sold = brs.filter((b) => (b.nightRates as { date: string }[]).some((n) => n.date === dateStr));
  const roomRevenue = sold.reduce((a, b) => a.plus(dec((b.nightRates as { date: string; rate: string }[]).find((n) => n.date === dateStr)!.rate)), new Decimal(0));
  const payments = await prisma.payment.findMany({ where: { createdAt: { gte: start, lt: end } } });
  const collected: Record<string, Decimal> = {};
  for (const p of payments) { const v = p.kind === "REFUND" ? dec(p.amount).neg() : dec(p.amount); collected[p.method] = (collected[p.method] ?? new Decimal(0)).plus(v); }
  const orders = await prisma.order.findMany({ where: { status: { in: ["RECEIVED", "PREPARING", "READY", "SERVED"] }, confirmedAt: { gte: start, lt: end } }, include: { lines: true } });
  const sales = (outlet: "REST" | "BAR") => orders.filter((o) => o.outlet === outlet).flatMap((o) => o.lines).reduce((a, l) => a.plus(dec(l.unitPrice).times(l.qty)), new Decimal(0));
  const tax = orders.flatMap((o) => o.lines).reduce((a, l) => a.plus(dec(l.taxAmount)), new Decimal(0));
  return {
    date: dateStr, totalRooms, roomsSold: sold.length,
    occupancyPct: totalRooms ? new Decimal(sold.length).div(totalRooms).times(100) : new Decimal(0),
    roomRevenue, arr: sold.length ? roomRevenue.div(sold.length) : new Decimal(0), revPar: totalRooms ? roomRevenue.div(totalRooms) : new Decimal(0),
    restaurantSales: sales("REST"), barSales: sales("BAR"), foodBarTax: tax, collected,
    arrivals: await prisma.booking.count({ where: { checkIn: date, status: { not: "CANCELLED" } } }),
    departures: await prisma.booking.count({ where: { checkOut: date, status: { in: ["CHECKED_IN", "CHECKED_OUT"] } } }),
    note: "Room revenue is what the occupied rooms earn for the night at their booked rates (before tax). Restaurant and bar sales are confirmed orders that day, before tax.",
  };
}
