import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/core/db";
import { decide } from "@/core/approvals";
import { setSetting } from "@/core/settings";
import { addDays, d, iso, todayStr } from "@/core/dates";
import { processOutbox } from "@/core/outbox";
import { fo, rest, crm } from "@/modules";
import { makeUser } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase();
const day = (n: number) => iso(addDays(d(todayStr()), n));
const ph = () => "96" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
let u: Record<string, any> = {}; let guest: any, phone: string, stay: any;

beforeAll(async () => {
  u.desk = await makeUser("crm_desk", ["front_desk"]); u.sup = await makeUser("crm_sup", ["front_office_supervisor"]);
  u.owner = await makeUser("crm_owner", ["owner"]); u.owner2 = await makeUser("crm_owner2", ["owner"]);
  await prisma.cashShift.updateMany({ where: { desk: "FRONT_DESK", status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
  await fo.openShift(u.desk, "FRONT_DESK", "0");
  const t = await prisma.roomType.create({ data: { code: "CR" + RUN, name: "t", baseRate: "2000" } });
  const room = await prisma.room.create({ data: { number: "CR-" + RUN, typeId: t.id } });
  phone = ph();
  stay = await fo.createBooking(u.desk, { guest: { name: "Crm Guest " + RUN, phone }, source: "WALK_IN", checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
  guest = stay.booking.guestId;
  await fo.checkIn(u.desk, stay.booking.id, { idType: "ID", idNumber: "1" });
  await fo.checkOut(u.desk, stay.booking.id, [{ method: "CASH", amount: "2000" }]);
});
afterAll(async () => { await setSetting(u.owner, "rewards.rules", null); await setSetting(u.owner, "offers.rules", null); });

describe("guest record", () => {
  it("a restaurant bill joins the same guest by phone number, and visits and spending add up", async () => {
    await prisma.cashShift.updateMany({ where: { desk: "REST", status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
    await fo.openShift(u.desk, "REST", "0");
    const tbl = await prisma.diningTable.create({ data: { outlet: "REST", name: "CR" + RUN } });
    const mi = await prisma.menuItem.create({ data: { outlet: "REST", category: "t", name: "CrmDish " + RUN, price: "500.00", taxKind: "food" } });
    const o = await rest.placeOrder(u.desk, { outlet: "REST", tableId: tbl.id, source: "STAFF", lines: [{ menuItemId: mi.id, qty: 1 }] });
    await rest.confirmOrder(u.desk, o.id, {});
    const g = await crm.attachGuestToBill(u.desk, o.billId!, { name: "ignored", phone: " " + phone.slice(0, 3) + " " + phone.slice(3) });
    expect(g.id).toBe(guest); // same person, not a duplicate
    await rest.settleBill(u.desk, o.billId!, [{ method: "CASH", amount: "500" }]);
    const p = await crm.guestProfile(guest);
    expect(p.stats.hotelVisits).toBe(1); expect(p.stats.restaurantVisits).toBe(1);
    expect(p.stats.spend.toNumber()).toBeGreaterThanOrEqual(2500);
    expect(p.bills.length).toBe(1);
  });
});

describe("rewards", () => {
  it("nothing is earned until management sets rules, then each stay and bill earns once", async () => {
    await setSetting(u.owner, "rewards.rules", null);
    const none = await crm.syncRewards(); expect(none.earned).toBe(0);
    await setSetting(u.owner, "rewards.rules", { earn: [{ source: "ROOM", pointsPer100: 5 }, { source: "RESTAURANT", pointsPer100: 2 }] });
    const before = await crm.rewardBalance(guest);
    await crm.syncRewards();
    expect((await crm.rewardBalance(guest)) - before).toBe(100 + 10); // 2000 room → 100, 500 food → 10
    const again = await crm.syncRewards(); void again;
    expect((await crm.rewardBalance(guest)) - before).toBe(110);
  });
  it("points cannot be edited, and a hand adjustment needs someone else to approve it", async () => {
    const e = await prisma.rewardEntry.findFirstOrThrow({ where: { guestId: guest } });
    await expect(prisma.rewardEntry.update({ where: { id: e.id }, data: { points: 9999 } })).rejects.toThrow();
    await expect(prisma.rewardEntry.delete({ where: { id: e.id } })).rejects.toThrow();
    const bal = await crm.rewardBalance(guest);
    const req = await crm.requestRewardAdjustment(u.sup, guest, 50, "Apology for slow service");
    expect(await crm.rewardBalance(guest)).toBe(bal); // nothing yet
    await expect(decide(u.sup, req.id, "APPROVED", "me")).rejects.toThrow(/own request/);
    await decide(u.owner, req.id, "APPROVED", "ok");
    expect(await crm.rewardBalance(guest)).toBe(bal + 50);
    await expect(crm.requestRewardAdjustment(u.sup, guest, -100000, "x")).rejects.toThrow(/only/);
    const use = await crm.requestRewardAdjustment(u.sup, guest, -30, "Used on dinner");
    await decide(u.owner, use.id, "APPROVED", "ok");
    expect(await crm.rewardBalance(guest)).toBe(bal + 20);
  });
});

describe("offers", () => {
  let offer: any; let other: any;
  it("go only to guests who agreed, and never to those who opted out", async () => {
    other = await prisma.guest.create({ data: { name: "No consent " + RUN, phone: ph() } });
    await crm.setConsent(u.sup, guest, true);
    offer = await crm.createOffer(u.owner, { title: "Come back " + RUN, message: "We miss you", benefit: "10% off the room", validFrom: day(0), validTo: day(30), audience: { minVisits: 2 } });
    const el = await crm.eligibleGuests(offer.audience as any);
    expect(el.some((x) => x.guest.id === guest)).toBe(true);
    expect(el.some((x) => x.guest.id === other.id)).toBe(false);
    const n = await crm.sendOffer(u.owner, offer.id);
    expect(n).toBeGreaterThanOrEqual(1);
    await expect(crm.sendOffer(u.owner, offer.id)).rejects.toThrow(/already been sent/);
    await processOutbox({ kinds: ["WHATSAPP"] });
    const wa = await prisma.mockExternal.findMany({ where: { system: "whatsapp", kind: "offer" } });
    expect(wa.some((m) => JSON.stringify(m.payload).includes("STOP"))).toBe(true);
    expect(wa.every((m) => m.target !== other.phone)).toBe(true);
  });
  it("a guest who replies STOP is not sent the next one", async () => {
    expect(await crm.optOutByPhone(phone)).toBeGreaterThanOrEqual(1);
    const o2 = await crm.createOffer(u.owner, { title: "Second " + RUN, message: "m", benefit: "b", validFrom: day(0), validTo: day(5), audience: {} });
    expect((await crm.eligibleGuests(o2.audience as any)).some((x) => x.guest.id === guest)).toBe(false);
  });
  it("shows which offers brought guests back, and a code is accepted once, for the guest it was sent to", async () => {
    await expect(crm.redeemOffer(u.sup, offer.code, { bookingId: stay.booking.id })).resolves.toMatchObject({ benefit: "10% off the room" });
    await expect(crm.redeemOffer(u.sup, offer.code, { bookingId: stay.booking.id })).rejects.toThrow(/already recorded/);
    const res = (await crm.offerResults()).find((r) => r.offer.id === offer.id)!;
    expect(res.sent).toBeGreaterThanOrEqual(1); expect(res.redeemed).toBe(1); expect(res.cameBack).toBeGreaterThanOrEqual(1);
    const stranger = await prisma.booking.findFirstOrThrow({ where: { guestId: { not: guest } } });
    await expect(crm.redeemOffer(u.sup, offer.code, { bookingId: stranger.id })).rejects.toThrow(/not sent/);
  });
});
