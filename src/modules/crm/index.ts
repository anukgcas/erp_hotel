import Decimal from "decimal.js";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { getSetting } from "@/core/settings";
import { enqueue } from "@/core/outbox";
import { d, iso, addDays, todayStr } from "@/core/dates";
import { requestApproval, registerApprovalHandler } from "@/core/approvals";
import type { SessionUser } from "@/core/auth";
import { billSummary } from "../restaurant";

export class CrmError extends Error {}
type Who = { id: string; name: string };
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());
const D0 = new Decimal(0);
const cleanPhone = (p?: string | null) => (p ?? "").replace(/[^\d+]/g, "");

// ---------------------------------------------------------------- one record for hotel and restaurant guests
export async function findOrCreateGuest(who: Who, g: { name: string; phone: string }, db: Tx | typeof prisma = prisma) {
  const phone = cleanPhone(g.phone);
  if (phone.length < 7) throw new CrmError("Enter the guest's phone number; it is how hotel and restaurant visits are joined");
  const found = await db.guest.findFirst({ where: { phone } }) ?? (await db.guest.findFirst({ where: { phone: g.phone.trim() } }));
  if (found) return found;
  if (!g.name.trim()) throw new CrmError("Enter the guest's name");
  const guest = await db.guest.create({ data: { name: g.name.trim(), phone } });
  await audit(db as Tx, who, { action: "guest.create", entity: "Guest", entityId: guest.id, newValue: { name: guest.name } });
  return guest;
}

// Link a restaurant or bar bill to a guest (by phone), so the visit and spending join the guest's profile.
export async function attachGuestToBill(who: Who, billId: string, g: { guestId?: string; name?: string; phone?: string }) {
  return prisma.$transaction(async (tx) => {
    const guest = g.guestId ? await tx.guest.findUniqueOrThrow({ where: { id: g.guestId } }) : await findOrCreateGuest(who, { name: g.name ?? "", phone: g.phone ?? "" }, tx);
    await tx.bill.update({ where: { id: billId }, data: { guestId: guest.id } });
    await audit(tx, who, { action: "crm.bill_guest", entity: "Bill", entityId: billId, newValue: { guestId: guest.id } });
    return guest;
  });
}

export async function saveGuest(who: Who, id: string, v: { name: string; phone?: string; email?: string }) {
  if (!v.name.trim()) throw new CrmError("Name is required");
  return prisma.$transaction(async (tx) => {
    const old = await tx.guest.findUniqueOrThrow({ where: { id } });
    const g = await tx.guest.update({ where: { id }, data: { name: v.name.trim(), phone: v.phone ? cleanPhone(v.phone) : null, email: v.email?.trim() || null } });
    await audit(tx, who, { action: "guest.update", entity: "Guest", entityId: id, oldValue: { name: old.name, phone: old.phone }, newValue: { name: g.name, phone: g.phone } });
    return g;
  });
}

// ---------------------------------------------------------------- consent
export async function setConsent(who: Who, guestId: string, agreed: boolean) {
  return prisma.$transaction(async (tx) => {
    const g = await tx.guest.findUniqueOrThrow({ where: { id: guestId } });
    if (agreed && !g.phone) throw new CrmError("The guest needs a phone number to receive offers");
    await tx.guest.update({ where: { id: guestId }, data: agreed ? { whatsappConsent: true, consentAt: new Date(), optedOutAt: null } : { whatsappConsent: false, optedOutAt: new Date() } });
    await audit(tx, who, { action: agreed ? "crm.consent_given" : "crm.opt_out", entity: "Guest", entityId: guestId, newValue: { agreed } });
  });
}
// The guest replied STOP (or similar) to a WhatsApp message.
export async function optOutByPhone(phone: string) {
  const p = cleanPhone(phone).replace(/^\+?91/, "");
  const gs = await prisma.guest.findMany({ where: { phone: { contains: p.slice(-10) } } });
  for (const g of gs) await setConsent({ id: "system", name: "Guest reply" }, g.id, false);
  return gs.length;
}

// ---------------------------------------------------------------- visits and spending
export type GuestStats = { visits: number; hotelVisits: number; restaurantVisits: number; spend: Decimal; lastVisit: string | null };
export async function guestStats(guestIds?: string[]): Promise<Map<string, GuestStats>> {
  const out = new Map<string, GuestStats>();
  const row = (id: string) => { let r = out.get(id); if (!r) { r = { visits: 0, hotelVisits: 0, restaurantVisits: 0, spend: D0, lastVisit: null }; out.set(id, r); } return r; };
  const bump = (r: GuestStats, date: string) => { if (!r.lastVisit || date > r.lastVisit) r.lastVisit = date; };
  const bookings = await prisma.booking.findMany({ where: { status: { in: ["CHECKED_IN", "CHECKED_OUT"] }, ...(guestIds ? { guestId: { in: guestIds } } : {}) }, include: { folio: { include: { lines: true } } } });
  for (const b of bookings) {
    const r = row(b.guestId); r.visits++; r.hotelVisits++; bump(r, iso(b.checkIn));
    r.spend = r.spend.plus((b.folio?.lines ?? []).reduce((a, l) => a.plus(dec(l.amount)).plus(dec(l.taxAmount)), D0));
  }
  const bills = await prisma.bill.findMany({ where: { status: "SETTLED", guestId: guestIds ? { in: guestIds } : { not: null } }, select: { id: true, guestId: true, closedAt: true } });
  for (const b of bills) {
    const r = row(b.guestId!); const s = await billSummary(prisma, b.id);
    r.visits++; r.restaurantVisits++; r.spend = r.spend.plus(s.total); bump(r, iso(b.closedAt ?? new Date()));
  }
  return out;
}

export async function guestProfile(guestId: string) {
  const guest = await prisma.guest.findUniqueOrThrow({ where: { id: guestId } });
  const stats = (await guestStats([guestId])).get(guestId) ?? { visits: 0, hotelVisits: 0, restaurantVisits: 0, spend: D0, lastVisit: null };
  const [bookings, bills, sends, cases] = await Promise.all([
    prisma.booking.findMany({ where: { guestId }, orderBy: { checkIn: "desc" }, take: 20 }),
    prisma.bill.findMany({ where: { guestId, status: "SETTLED" }, orderBy: { closedAt: "desc" }, take: 20 }),
    prisma.offerSend.findMany({ where: { guestId }, include: { offer: true }, orderBy: { sentAt: "desc" }, take: 10 }),
    prisma.case.findMany({ where: { guestId }, orderBy: { createdAt: "desc" }, take: 10 }),
  ]);
  const billTotals = await Promise.all(bills.map(async (b) => ({ bill: b, total: (await billSummary(prisma, b.id)).total })));
  return { guest, stats, bookings, bills: billTotals, sends, cases, points: await rewardBalance(guestId), history: await rewardHistory(guestId) };
}

export async function searchGuests(q: string) {
  const t = q.trim(); if (t.length < 2) return [];
  return prisma.guest.findMany({ where: { OR: [{ name: { contains: t, mode: "insensitive" } }, { phone: { contains: t } }] }, take: 30, orderBy: { name: "asc" } });
}

// ---------------------------------------------------------------- rewards
type RewardRules = { earn?: { source: "ROOM" | "RESTAURANT" | "BAR"; pointsPer100: number }[] } | null;

export async function rewardBalance(guestId: string) {
  const a = await prisma.rewardEntry.aggregate({ _sum: { points: true }, where: { guestId } });
  return a._sum.points ?? 0;
}
export const rewardHistory = (guestId: string) => prisma.rewardEntry.findMany({ where: { guestId }, orderBy: { createdAt: "desc" }, take: 50 });

// Points for finished stays and settled bills, by the rules management set. Safe to run again: each booking or bill earns once.
export async function syncRewards(asOf = todayStr()) {
  const rules = await getSetting<RewardRules>("rewards.rules");
  const rate = (s: string) => rules?.earn?.find((e) => e.source === s)?.pointsPer100 ?? 0;
  if (!rules?.earn?.length) return { earned: 0 };
  const since = addDays(d(asOf), -60); let earned = 0;
  const bookings = await prisma.booking.findMany({ where: { status: "CHECKED_OUT", checkOut: { gte: since } }, include: { folio: { include: { lines: true } } } });
  for (const b of bookings) {
    const key = `earn:booking:${b.id}`; if (await prisma.rewardEntry.findUnique({ where: { sourceKey: key } })) continue;
    const base = (b.folio?.lines ?? []).filter((l) => l.kind === "ROOM").reduce((a, l) => a.plus(dec(l.amount)), D0);
    const pts = base.gt(0) ? base.times(rate("ROOM")).div(100).floor().toNumber() : 0; if (pts <= 0) continue;
    await prisma.rewardEntry.create({ data: { guestId: b.guestId, points: pts, kind: "EARN", reason: `Stay ${b.ref ?? b.id}`, sourceKey: key, createdByName: "System" } }); earned += pts;
  }
  const bills = await prisma.bill.findMany({ where: { status: "SETTLED", guestId: { not: null }, closedAt: { gte: since } }, select: { id: true, outlet: true, guestId: true, number: true } });
  for (const b of bills) {
    const key = `earn:bill:${b.id}`; if (await prisma.rewardEntry.findUnique({ where: { sourceKey: key } })) continue;
    const s = await billSummary(prisma, b.id); const base = s.net.plus(s.adjustments);
    const pts = base.gt(0) ? base.times(rate(b.outlet === "BAR" ? "BAR" : "RESTAURANT")).div(100).floor().toNumber() : 0; if (pts <= 0) continue;
    await prisma.rewardEntry.create({ data: { guestId: b.guestId!, points: pts, kind: "EARN", reason: `Bill ${b.number}`, sourceKey: key, createdByName: "System" } }); earned += pts;
  }
  return { earned };
}

// Adding or using points by hand always needs approval from someone else.
export async function requestRewardAdjustment(user: SessionUser, guestId: string, points: number, reason: string) {
  if (!Number.isInteger(points) || points === 0) throw new CrmError("Points must be a whole number, not zero");
  if (!reason.trim()) throw new CrmError("A reason is required");
  const bal = await rewardBalance(guestId);
  if (points < 0 && bal + points < 0) throw new CrmError(`The guest has only ${bal} points`);
  return requestApproval(user, { actionType: "crm.reward_adjustment", reason, entityType: "Guest", entityId: guestId, payload: { points, by: { id: user.id, name: user.name } } });
}
registerApprovalHandler("crm.reward_adjustment", async (tx, r) => {
  if (r.entityType !== "Guest") return;
  const p = r.payload as { points: number; by: { id: string; name: string } };
  const bal = (await tx.rewardEntry.aggregate({ _sum: { points: true }, where: { guestId: r.entityId! } }))._sum.points ?? 0;
  if (bal + p.points < 0) throw new CrmError("The guest no longer has enough points");
  await tx.rewardEntry.create({ data: { guestId: r.entityId!, points: p.points, kind: p.points < 0 ? "REDEEM" : "ADJUST", reason: `Approved request ${r.id}`, sourceKey: `adj:${r.id}`, approvalRequestId: r.id, createdById: p.by.id, createdByName: p.by.name } });
  await audit(tx, p.by, { action: "crm.reward_adjusted", entity: "Guest", entityId: r.entityId!, newValue: { points: p.points, request: r.id } });
});

// ---------------------------------------------------------------- offers
export type Audience = { minVisits?: number; minSpend?: number; lapsedDays?: number; source?: "ANY" | "HOTEL" | "RESTAURANT"; minPoints?: number };

export async function createOffer(who: Who, o: { title: string; message: string; benefit: string; validFrom: string; validTo: string; code?: string; audience: Audience }) {
  if (!o.title.trim() || !o.message.trim() || !o.benefit.trim()) throw new CrmError("Title, message and what the guest gets are required");
  if (d(o.validTo) < d(o.validFrom)) throw new CrmError("The offer must end after it starts");
  const code = (o.code?.trim() || `OFF${Date.now().toString(36).toUpperCase()}`).toUpperCase();
  return prisma.$transaction(async (tx) => {
    if (await tx.offer.findUnique({ where: { code } })) throw new CrmError("That offer code is already used");
    const offer = await tx.offer.create({ data: { code, title: o.title.trim(), message: o.message.trim(), benefit: o.benefit.trim(), validFrom: d(o.validFrom), validTo: d(o.validTo), audience: o.audience as object, createdBy: who.name } });
    await audit(tx, who, { action: "offer.create", entity: "Offer", entityId: offer.id, newValue: { code, audience: o.audience } });
    return offer;
  });
}

// Guests who agreed to offers, have not opted out, and match the group. Nobody else is ever included.
export async function eligibleGuests(a: Audience) {
  const rules = await getSetting<{ minDaysBetweenOffers?: number } | null>("offers.rules");
  const guests = await prisma.guest.findMany({ where: { whatsappConsent: true, optedOutAt: null, phone: { not: null } } });
  const stats = await guestStats(guests.map((g) => g.id));
  const today = d(todayStr()); const out = [];
  for (const g of guests) {
    const s = stats.get(g.id) ?? { visits: 0, hotelVisits: 0, restaurantVisits: 0, spend: D0, lastVisit: null };
    if (a.minVisits != null && s.visits < a.minVisits) continue;
    if (a.minSpend != null && s.spend.lt(a.minSpend)) continue;
    if (a.source === "HOTEL" && s.hotelVisits === 0) continue;
    if (a.source === "RESTAURANT" && s.restaurantVisits === 0) continue;
    if (a.lapsedDays != null && (!s.lastVisit || d(s.lastVisit) > addDays(today, -a.lapsedDays))) continue;
    if (a.minPoints != null && (await rewardBalance(g.id)) < a.minPoints) continue;
    if (rules?.minDaysBetweenOffers) {
      const last = await prisma.offerSend.findFirst({ where: { guestId: g.id }, orderBy: { sentAt: "desc" } });
      if (last && last.sentAt > addDays(new Date(), -rules.minDaysBetweenOffers)) continue;
    }
    out.push({ guest: g, stats: s });
  }
  return out;
}

export async function sendOffer(who: Who, offerId: string) {
  const offer = await prisma.offer.findUniqueOrThrow({ where: { id: offerId } });
  if (offer.status !== "DRAFT") throw new CrmError("This offer has already been sent");
  if (d(todayStr()) > offer.validTo) throw new CrmError("This offer has already expired");
  const targets = await eligibleGuests(offer.audience as Audience);
  return prisma.$transaction(async (tx) => {
    for (const { guest } of targets) {
      await tx.offerSend.create({ data: { offerId, guestId: guest.id, phone: guest.phone! } });
      await enqueue(tx, { kind: "WHATSAPP", target: guest.phone!, payload: { template: "offer", vars: { name: guest.name, title: offer.title, message: offer.message, benefit: offer.benefit, code: offer.code, validTo: iso(offer.validTo), optOut: "Reply STOP to stop receiving offers" } }, dedupeKey: `wa:offer:${offerId}:${guest.id}` });
    }
    await tx.offer.update({ where: { id: offerId }, data: { status: "SENT", sentAt: new Date() } });
    await audit(tx, who, { action: "offer.send", entity: "Offer", entityId: offerId, newValue: { recipients: targets.length } });
    return targets.length;
  });
}

// Staff enter the code the guest quotes at check-in or on the restaurant bill.
export async function redeemOffer(who: Who, code: string, target: { bookingId?: string; billId?: string }) {
  const offer = await prisma.offer.findUnique({ where: { code: code.trim().toUpperCase() } });
  if (!offer || offer.status === "DRAFT") throw new CrmError("No such offer");
  const today = d(todayStr()); if (today < offer.validFrom || today > offer.validTo) throw new CrmError("This offer is not valid today");
  let guestId: string, entityType: string, entityId: string;
  if (target.bookingId) { const b = await prisma.booking.findUniqueOrThrow({ where: { id: target.bookingId } }); guestId = b.guestId; entityType = "Booking"; entityId = b.id; }
  else if (target.billId) { const b = await prisma.bill.findUniqueOrThrow({ where: { id: target.billId } }); if (!b.guestId) throw new CrmError("Add the guest to the bill first"); guestId = b.guestId; entityType = "Bill"; entityId = b.id; }
  else throw new CrmError("Choose a booking or a bill");
  if (!(await prisma.offerSend.findUnique({ where: { offerId_guestId: { offerId: offer.id, guestId } } }))) throw new CrmError("This offer was not sent to this guest");
  return prisma.$transaction(async (tx) => {
    if (await tx.offerRedemption.findUnique({ where: { offerId_entityType_entityId: { offerId: offer.id, entityType, entityId } } })) throw new CrmError("This offer is already recorded on it");
    const r = await tx.offerRedemption.create({ data: { offerId: offer.id, guestId, entityType, entityId, byId: who.id } });
    await audit(tx, who, { action: "offer.redeem", entity: "Offer", entityId: offer.id, newValue: { entityType, entityId } });
    return { redemption: r, benefit: offer.benefit };
  });
}

// Which offers brought guests back: guests who got it, and then stayed or ate here during its dates; and those who quoted its code.
export async function offerResults() {
  const offers = await prisma.offer.findMany({ where: { status: { not: "DRAFT" } }, include: { sends: true, redemptions: true }, orderBy: { createdAt: "desc" } });
  const out = [];
  for (const o of offers) {
    const ids = o.sends.map((s) => s.guestId);
    const stats = ids.length ? await guestStatsBetween(ids, iso(o.validFrom), iso(o.validTo)) : new Map<string, { visits: number; spend: Decimal }>();
    const back = [...stats.values()].filter((s) => s.visits > 0);
    out.push({ offer: o, sent: o.sends.length, cameBack: back.length, redeemed: o.redemptions.length, spendFromReturning: back.reduce((a, s) => a.plus(s.spend), D0), rate: o.sends.length ? Math.round((back.length / o.sends.length) * 1000) / 10 : 0 });
  }
  return out;
}
async function guestStatsBetween(ids: string[], from: string, to: string) {
  const out = new Map<string, { visits: number; spend: Decimal }>();
  const add = (id: string, spend: Decimal) => { const r = out.get(id) ?? { visits: 0, spend: D0 }; r.visits++; r.spend = r.spend.plus(spend); out.set(id, r); };
  for (const b of await prisma.booking.findMany({ where: { guestId: { in: ids }, status: { in: ["CHECKED_IN", "CHECKED_OUT"] }, checkIn: { gte: d(from), lte: d(to) } }, include: { folio: { include: { lines: true } } } }))
    add(b.guestId, (b.folio?.lines ?? []).reduce((a, l) => a.plus(dec(l.amount)).plus(dec(l.taxAmount)), D0));
  const start = new Date(from + "T00:00:00+05:30"), end = new Date(iso(addDays(d(to), 1)) + "T00:00:00+05:30");
  for (const b of await prisma.bill.findMany({ where: { guestId: { in: ids }, status: "SETTLED", closedAt: { gte: start, lt: end } }, select: { id: true, guestId: true } })) add(b.guestId!, (await billSummary(prisma, b.id)).total);
  return out;
}
