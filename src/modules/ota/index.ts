import Decimal from "decimal.js";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { enqueue, registerOutboxHandler } from "@/core/outbox";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { addDays, d, eachDate, iso, todayStr } from "@/core/dates";
import { adapters } from "@/adapters";
import type { OtaAvailability } from "@/adapters/types";
import * as fo from "../frontoffice";

export class OtaError extends Error {}
type Who = { id: string; name: string };

// ---------------------------------------------------------------- what we offer
export async function availableCount(db: Tx | typeof prisma, typeId: string, date: Date): Promise<number> {
  const total = await db.room.count({ where: { typeId, active: true } });
  const held = await db.roomHold.count({ where: { active: true, startDate: { lte: date }, endDate: { gt: date }, room: { typeId, active: true } } });
  return Math.max(0, total - held);
}

export async function offerFor(db: Tx | typeof prisma, channelId: string, typeId: string, date: Date) {
  const inv = await db.channelInventory.findUnique({ where: { channelId_roomTypeId_date: { channelId, roomTypeId: typeId, date } } });
  const avail = await availableCount(db, typeId, date);
  const available = inv?.closed ? 0 : Math.min(avail, inv?.maxOffer ?? avail);
  const base = await db.roomType.findUniqueOrThrow({ where: { id: typeId } });
  const rate = inv?.rate ? new Decimal(inv.rate.toString()) : await fo.rateFor(db as Tx, typeId, date);
  return { available, rate: rate.toFixed(2), closed: !!inv?.closed, baseRate: new Decimal(base.baseRate.toString()).toFixed(2) };
}

const HORIZON_DAYS = 120;

// ---------------------------------------------------------------- push (queued, retried)
// Called whenever rooms are sold, freed or blocked anywhere: queues an update for every website.
export async function markAvailabilityChanged(tx: Tx, typeIds: string[], from: Date, to: Date) {
  const channels = await tx.channel.findMany({ where: { active: true }, include: { roomMaps: true } });
  for (const ch of channels) {
    for (const typeId of typeIds) {
      if (!ch.roomMaps.some((m) => m.roomTypeId === typeId)) continue;
      const pending = await tx.outbox.findFirst({ where: { kind: "OTA_PUSH", target: ch.code, status: "PENDING", payload: { path: ["roomTypeId"], equals: typeId } } });
      if (pending) {
        const p = pending.payload as { from: string; to: string };
        await tx.outbox.update({ where: { id: pending.id }, data: { payload: { roomTypeId: typeId, from: p.from < iso(from) ? p.from : iso(from), to: p.to > iso(to) ? p.to : iso(to) } } });
      } else {
        await enqueue(tx, { kind: "OTA_PUSH", target: ch.code, payload: { roomTypeId: typeId, from: iso(from), to: iso(to) } });
      }
    }
  }
}
fo.setAvailabilityHook(markAvailabilityChanged);

// Delivery builds the message from the CURRENT state, so a retry after an outage always sends the latest truth.
registerOutboxHandler("OTA_PUSH", async (p: { roomTypeId: string; from: string; to: string }, channelCode) => {
  const ch = await prisma.channel.findUniqueOrThrow({ where: { code: channelCode! }, include: { roomMaps: true } });
  const map = ch.roomMaps.find((m) => m.roomTypeId === p.roomTypeId);
  if (!map || !ch.active) return;
  const items: OtaAvailability[] = [];
  for (const dt of eachDate(d(p.from), d(p.to))) {
    const o = await offerFor(prisma, ch.id, p.roomTypeId, dt);
    items.push({ externalRoomId: map.externalRoomId, date: iso(dt), available: o.available, rate: o.rate, closed: o.closed });
  }
  await adapters().ota.pushAvailability(ch.code, items);
  await prisma.channel.update({ where: { id: ch.id }, data: { lastOkAt: new Date() } });
});

// Authorised staff change a price or close sales for chosen dates. Every change is kept with who made it.
export async function setChannelInventory(who: Who, o: { channelId: string; roomTypeId: string; from: string; to: string; rate?: string | null; closed?: boolean; maxOffer?: number | null }) {
  const from = d(o.from), to = addDays(d(o.to), 1);
  if (to <= from) throw new OtaError("End date is before the start date");
  if (o.rate !== undefined && o.rate !== null && o.rate !== "" && !/^\d+(\.\d{1,2})?$/.test(o.rate)) throw new OtaError("Price must be an amount like 2500 or 2500.50");
  await prisma.$transaction(async (tx) => {
    const ch = await tx.channel.findUniqueOrThrow({ where: { id: o.channelId } });
    for (const dt of eachDate(from, to)) {
      const key = { channelId: o.channelId, roomTypeId: o.roomTypeId, date: dt };
      const cur = await tx.channelInventory.findUnique({ where: { channelId_roomTypeId_date: key } });
      const newRate = o.rate === undefined ? (cur?.rate ?? null) : o.rate === null || o.rate === "" ? null : new Decimal(o.rate);
      const newClosed = o.closed ?? cur?.closed ?? false;
      const newMax = o.maxOffer === undefined ? (cur?.maxOffer ?? null) : o.maxOffer;
      const same = (cur?.rate?.toString() ?? null) === (newRate?.toString() ?? null) && (cur?.closed ?? false) === newClosed && (cur?.maxOffer ?? null) === newMax;
      if (same) continue;
      await tx.channelInventory.upsert({ where: { channelId_roomTypeId_date: key }, create: { ...key, rate: newRate, closed: newClosed, maxOffer: newMax }, update: { rate: newRate, closed: newClosed, maxOffer: newMax } });
      await tx.channelRateChange.create({ data: { channelId: o.channelId, roomTypeId: o.roomTypeId, date: dt, oldRate: cur?.rate ?? null, newRate, oldClosed: cur?.closed ?? false, newClosed, changedById: who.id, changedByName: who.name } });
    }
    await audit(tx, who, { action: "ota.inventory_change", entity: "Channel", entityId: ch.code, newValue: { roomTypeId: o.roomTypeId, from: o.from, to: o.to, rate: o.rate, closed: o.closed, maxOffer: o.maxOffer } });
    await markAvailabilityChanged(tx, [o.roomTypeId], from, to);
  });
}

// Full refresh of everything on offer (used by "Sync now" and first-time setup).
export async function queueFullSync(who: Who | null) {
  await prisma.$transaction(async (tx) => {
    const types = await tx.roomType.findMany();
    await markAvailabilityChanged(tx, types.map((t) => t.id), d(todayStr()), addDays(d(todayStr()), HORIZON_DAYS));
    await audit(tx, who, { action: "ota.full_sync_queued", entity: "Channel" });
  });
}

// ---------------------------------------------------------------- pull (bookings, changes, cancellations)
const SYSTEM = (code: string): Who => ({ id: "system", name: "Online booking: " + code });

export async function pullOtaBookings() {
  const out = { created: 0, changed: 0, cancelled: 0, conflicts: 0, errors: [] as string[] };
  const channels = await prisma.channel.findMany({ where: { active: true }, include: { roomMaps: true } });
  for (const ch of channels) {
    let events;
    try { events = await adapters().ota.pullEvents(ch.code); } catch (e: any) { out.errors.push(`${ch.name}: ${e.message}`); continue; }
    const done: string[] = [];
    for (const ev of events) {
      try {
        const existing = await prisma.booking.findUnique({ where: { channelId_externalRef: { channelId: ch.id, externalRef: ev.externalRef } } });
        if (ev.type === "CANCEL") {
          if (existing && existing.status === "BOOKED") { await fo.cancelBooking(SYSTEM(ch.code), existing.id, "Cancelled on " + ch.name); out.cancelled++; }
        } else if (existing) {
          if (existing.status === "BOOKED" && (iso(existing.checkIn) !== ev.checkIn || iso(existing.checkOut) !== ev.checkOut)) { await fo.changeBookingDates(SYSTEM(ch.code), existing.id, ev.checkIn, ev.checkOut); out.changed++; }
        } else {
          const map = ch.roomMaps.find((m) => m.externalRoomId === ev.externalRoomId);
          if (!map) throw new OtaError(`Unknown room code ${ev.externalRoomId} from ${ch.name}`);
          await fo.createBooking(SYSTEM(ch.code), { guest: ev.guest, source: "OTA", channelId: ch.id, externalRef: ev.externalRef, checkIn: ev.checkIn, checkOut: ev.checkOut, roomTypeId: map.roomTypeId, roomCount: ev.rooms, adults: ev.adults });
          out.created++;
        }
        done.push(ev.id);
      } catch (e: any) {
        // We never overbook: a clash becomes an alert for the supervisor to resolve (move or contact the guest).
        out.conflicts++;
        await prisma.$transaction((tx) => raiseAlert(tx, { type: "OTA_CONFLICT", severity: "HIGH", title: `${ch.name} booking ${ev.externalRef} could not be placed`, detail: `${e.message}. Guest ${ev.guest.name}, ${ev.checkIn} to ${ev.checkOut}. Resolve with the guest or the website.`, entityType: "Channel", entityId: ch.code, dedupeKey: `ota-conflict:${ch.code}:${ev.externalRef}:${ev.type}`, ownerRole: "front_office_supervisor" }));
        done.push(ev.id); // handled (as an alert), do not retry forever
      }
    }
    if (done.length) await adapters().ota.ack(ch.code, done).catch(() => {});
  }
  return out;
}

// ---------------------------------------------------------------- warning when a website is not receiving updates
export async function checkStaleChannels() {
  const mins = await getSetting<number | null>("ota.stale_minutes");
  if (!mins) return 0;
  const cutoff = new Date(Date.now() - mins * 60_000);
  const stale = await prisma.outbox.groupBy({ by: ["target"], where: { kind: "OTA_PUSH", status: { in: ["PENDING", "FAILED"] }, createdAt: { lt: cutoff } }, _count: true });
  for (const s of stale) {
    await prisma.$transaction((tx) => raiseAlert(tx, { type: "OTA_STALE", severity: "HIGH", title: `${s.target} has not received our updates for over ${mins} minutes`, detail: `${s._count} update(s) are waiting. Rooms could be sold twice until this is fixed.`, entityType: "Channel", entityId: s.target ?? undefined, dedupeKey: `ota-stale:${s.target}:${new Date().toISOString().slice(0, 13)}`, ownerRole: "front_office_supervisor" }));
  }
  return stale.length;
}

export async function channelStatus() {
  const channels = await prisma.channel.findMany({ orderBy: { name: "asc" } });
  const out = [];
  for (const c of channels) {
    const pending = await prisma.outbox.count({ where: { kind: "OTA_PUSH", target: c.code, status: "PENDING" } });
    const oldest = await prisma.outbox.findFirst({ where: { kind: "OTA_PUSH", target: c.code, status: "PENDING" }, orderBy: { createdAt: "asc" } });
    const failing = await prisma.outbox.findFirst({ where: { kind: "OTA_PUSH", target: c.code, status: "PENDING", attempts: { gt: 0 } }, orderBy: { createdAt: "asc" } });
    out.push({ channel: c, pending, oldestAt: oldest?.createdAt ?? null, lastError: failing?.lastError ?? null });
  }
  return out;
}
