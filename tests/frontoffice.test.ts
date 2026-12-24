import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { decide } from "@/core/approvals";
import { setSetting } from "@/core/settings";
import { addDays, d, iso, todayStr } from "@/core/dates";
import { processOutbox } from "@/core/outbox";
import { checkInternet, setProbe } from "@/core/connectivity";
import * as fo from "@/modules/frontoffice";
import { makeUser } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase();
let desk: any, owner: any, typeId: string, rooms: { id: string; number: string }[];
const today = () => d(todayStr());
const day = (n: number) => iso(addDays(today(), n));
const guest = (n = "Guest " + RUN) => ({ name: n, phone: "98" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0") });
const cash = (amount: string) => ({ method: "CASH" as const, amount });

async function freshShift() {
  await prisma.cashShift.updateMany({ where: { desk: "FRONT_DESK", status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
  return fo.openShift(desk, "FRONT_DESK", "1000");
}

beforeAll(async () => {
  desk = await makeUser("fo_desk", ["front_desk"]);
  owner = await makeUser("fo_owner", ["owner"]);
  const t = await prisma.roomType.create({ data: { code: "T" + RUN, name: "Test " + RUN, baseRate: "1500.00", capacity: 2 } });
  typeId = t.id;
  rooms = [];
  for (let i = 1; i <= 3; i++) rooms.push(await prisma.room.create({ data: { number: `${RUN}-${i}`, typeId, floor: 1 } }));
  await setSetting(null, "tax.rates", []);
});

describe("double booking is impossible", () => {
  it("assigns free rooms and refuses a clash on overlapping dates", async () => {
    const [r1] = rooms;
    await fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(30), checkOut: day(33), roomIds: [r1.id] });
    await expect(fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(32), checkOut: day(35), roomIds: [r1.id] })).rejects.toThrow(/not free/);
    await expect(fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(29), checkOut: day(31), roomIds: [r1.id] })).rejects.toThrow(/not free/);
    // checkout day is free for the next guest
    await fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(33), checkOut: day(34), roomIds: [r1.id] });
  });
  it("the database itself rejects overlapping holds, even from raw SQL", async () => {
    const r = rooms[1];
    await prisma.$executeRawUnsafe(`INSERT INTO "RoomHold" (id, "roomId", "startDate", "endDate", kind) VALUES ('h1${RUN}', '${r.id}', '${day(40)}', '${day(42)}', 'REPAIR')`);
    await expect(prisma.$executeRawUnsafe(`INSERT INTO "RoomHold" (id, "roomId", "startDate", "endDate", kind) VALUES ('h2${RUN}', '${r.id}', '${day(41)}', '${day(43)}', 'REPAIR')`)).rejects.toThrow(/room_hold_no_overlap|exclusion/);
    await expect(fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(41), checkOut: day(42), roomIds: [r.id] })).rejects.toThrow(/not free/); // a repair blocks sales too
  });
  it("two people booking the last room at the same moment: exactly one wins", async () => {
    const t2 = await prisma.roomType.create({ data: { code: "L" + RUN, name: "Last room", baseRate: "1000" } });
    await prisma.room.create({ data: { number: `${RUN}-L`, typeId: t2.id } });
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(50), checkOut: day(52), roomTypeId: t2.id })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const msgs = results.filter((r) => r.status === "rejected").map((r: any) => r.reason.message);
    expect(msgs.every((m) => /free|just taken/.test(m))).toBe(true);
  });
  it("cancelling frees the room, and the cancelled booking stays on record with a reason", async () => {
    const r = rooms[2];
    const { booking } = await fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(60), checkOut: day(62), roomIds: [r.id] });
    await expect(fo.cancelBooking(desk, booking.id, " ")).rejects.toThrow(/reason/);
    await fo.cancelBooking(desk, booking.id, "Guest changed plans");
    await fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(60), checkOut: day(62), roomIds: [r.id] });
    const kept = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(kept.status).toBe("CANCELLED");
    expect(kept.cancelReason).toBe("Guest changed plans");
    expect(kept.cancelledById).toBe(desk.id);
  });
});

describe("rates", () => {
  it("uses company rate over season rate over base, and freezes nightly rates at booking", async () => {
    const corp = await prisma.corporateAccount.create({ data: { name: "Acme " + RUN, creditLimit: "50000" } });
    await prisma.ratePrice.create({ data: { roomTypeId: typeId, kind: "SEASON", label: "Peak", fromDate: d(day(70)), toDate: d(day(71)), rate: "2500.00" } });
    await prisma.ratePrice.create({ data: { roomTypeId: typeId, kind: "COMPANY", label: "Acme", fromDate: d(day(70)), toDate: d(day(80)), corporateId: corp.id, rate: "1800.00" } });
    const a = await fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(70), checkOut: day(73), roomTypeId: typeId });
    const nrA = (await prisma.bookingRoom.findFirstOrThrow({ where: { bookingId: a.booking.id } })).nightRates as any[];
    expect(nrA.map((n) => n.rate)).toEqual(["2500.00", "2500.00", "1500.00"]); // two peak nights then base
    const b = await fo.createBooking(desk, { guest: guest(), source: "CORPORATE", corporateId: corp.id, checkIn: day(70), checkOut: day(72), roomTypeId: typeId });
    const nrB = (await prisma.bookingRoom.findFirstOrThrow({ where: { bookingId: b.booking.id } })).nightRates as any[];
    expect(nrB.map((n) => n.rate)).toEqual(["1800.00", "1800.00"]);
    await prisma.ratePrice.updateMany({ where: { roomTypeId: typeId }, data: { rate: "9999.00" } });
    expect(((await prisma.bookingRoom.findFirstOrThrow({ where: { bookingId: a.booking.id } })).nightRates as any[])[0].rate).toBe("2500.00"); // frozen
  });
});

describe("stay, bill and cash", () => {
  it("full flow: advance, check-in rules, charge, checkout, closed bill, housekeeping told", async () => {
    await freshShift();
    await setSetting(null, "tax.rates", [{ name: "Room GST (test)", ratePct: 12, appliesTo: "room" }]);
    const room = await prisma.room.create({ data: { number: `${RUN}-F1`, typeId } });
    const { booking, folio } = await fo.createBooking(desk, { guest: guest("Flow Guest"), source: "WALK_IN", checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
    await fo.takeAdvance(desk, folio.id, cash("500"));
    await expect(fo.checkIn(desk, booking.id, {})).rejects.toThrow(/ID proof/);
    await prisma.room.update({ where: { id: room.id }, data: { hkStatus: "DIRTY" } });
    await expect(fo.checkIn(desk, booking.id, { idType: "Aadhaar", idNumber: "1234" })).rejects.toThrow(/not ready/);
    await prisma.room.update({ where: { id: room.id }, data: { hkStatus: "READY" } });
    await fo.checkIn(desk, booking.id, { idType: "Aadhaar", idNumber: "1234" });
    await fo.postCharge(desk, folio.id, { kind: "EXTRA", description: "Extra bed", amount: "300" });
    await expect(fo.checkOut(desk, booking.id, [])).rejects.toThrow(/still due/); // balance not paid
    const s = await fo.folioSummary(prisma, folio.id);
    expect(s.charges.toString()).toBe("300"); // room night is posted at checkout
    // 1500 room + 12% = 1680; extra bed 300 (no 'extra' rate set) => 1980; advance 500 => 1480 due
    const done = await fo.checkOut(desk, booking.id, [cash("1480")]);
    expect(done.grand.toFixed(2)).toBe("1980.00");
    expect(done.balance.toFixed(2)).toBe("0.00");
    const f = await prisma.folio.findUniqueOrThrow({ where: { id: folio.id } });
    expect(f.status).toBe("CLOSED");
    expect((await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).hkStatus).toBe("DIRTY");
    expect(await prisma.hkTask.count({ where: { roomId: room.id, type: "CHECKOUT_CLEAN" } })).toBe(1);
    // closed bill takes no more entries, and money rows can never be edited
    await expect(prisma.folioLine.create({ data: { folioId: folio.id, kind: "EXTRA", description: "late", amount: 1, serviceDate: today() } })).rejects.toThrow(/closed/);
    await expect(prisma.$executeRawUnsafe(`UPDATE "Payment" SET amount = 1 WHERE "folioId" = '${folio.id}'`)).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe(`DELETE FROM "FolioLine" WHERE "folioId" = '${folio.id}'`)).rejects.toThrow(/append-only/);
    await setSetting(null, "tax.rates", []);
  });
  it("advance larger than the bill blocks checkout until a refund is approved", async () => {
    await freshShift();
    const room = await prisma.room.create({ data: { number: `${RUN}-F2`, typeId } });
    const { booking, folio } = await fo.createBooking(desk, { guest: guest(), source: "WALK_IN", checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
    await fo.takeAdvance(desk, folio.id, cash("2000"));
    await fo.checkIn(desk, booking.id, { idType: "PAN", idNumber: "X" });
    await expect(fo.checkOut(desk, booking.id, [])).rejects.toThrow(/exceed the bill by ₹500.00/);
    const req = await fo.requestRefund(desk, folio.id, cash("500"), "Overpaid advance");
    await expect(decide(desk, req.id, "APPROVED", "")).rejects.toThrow(); // requester cannot approve
    await decide(owner, req.id, "APPROVED", "ok");
    const s = await fo.checkOut(desk, booking.id, []);
    expect(s.balance.toFixed(2)).toBe("0.00");
    expect(await prisma.payment.count({ where: { folioId: folio.id, kind: "REFUND" } })).toBe(1);
  });
  it("payments need an open shift, and UPI/card need a reference", async () => {
    await prisma.cashShift.updateMany({ where: { desk: "FRONT_DESK", status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
    const room = await prisma.room.create({ data: { number: `${RUN}-F3`, typeId } });
    const { folio } = await fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(90), checkOut: day(91), roomIds: [room.id] });
    await expect(fo.takeAdvance(desk, folio.id, cash("100"))).rejects.toThrow(/Open a cash shift/);
    await fo.openShift(desk, "FRONT_DESK", "0");
    await expect(fo.takeAdvance(desk, folio.id, { method: "UPI", amount: "100" })).rejects.toThrow(/reference/);
    await fo.takeAdvance(desk, folio.id, { method: "UPI", amount: "100", reference: "UPI123" });
  });
  it("shift closing: expected cash is computed, a count is required, a difference needs a reason and raises an alert", async () => {
    const shift = await freshShift(); // float 1000
    const room = await prisma.room.create({ data: { number: `${RUN}-S1`, typeId } });
    const { folio } = await fo.createBooking(desk, { guest: guest(), source: "DIRECT", checkIn: day(95), checkOut: day(96), roomIds: [room.id] });
    await fo.takeAdvance(desk, folio.id, cash("700"));
    await fo.takeAdvance(desk, folio.id, { method: "UPI", amount: "300", reference: "U1" }); // not cash
    const t = await fo.shiftTotals(prisma, shift.id);
    expect(t.expectedCash.toFixed(2)).toBe("1700.00");
    expect(t.byMethod.UPI.toFixed(2)).toBe("300.00");
    await expect(fo.closeShift(desk, shift.id, "", "")).rejects.toThrow(/Count the cash/);
    await expect(fo.closeShift(desk, shift.id, "1650", "")).rejects.toThrow(/short by ₹50.00/);
    const r = await fo.closeShift(desk, shift.id, "1650", "Gave change from own pocket");
    expect(r.variance.toFixed(2)).toBe("-50.00");
    const alert = await prisma.alert.findUnique({ where: { dedupeKey: "shift:" + shift.id } });
    expect(alert?.type).toBe("CASH_VARIANCE");
    await expect(fo.closeShift(desk, shift.id, "1700", "")).rejects.toThrow(/already closed/);
  });
  it("a balanced shift closes without an alert", async () => {
    const shift = await freshShift();
    await fo.closeShift(desk, shift.id, "1000");
    expect(await prisma.alert.findUnique({ where: { dedupeKey: "shift:" + shift.id } })).toBeNull();
  });
});

describe("approvals on the guest bill", () => {
  it("discount is posted only after approval; bill lines can be reversed once, with approval", async () => {
    await freshShift();
    const room = await prisma.room.create({ data: { number: `${RUN}-D1`, typeId } });
    const { booking, folio } = await fo.createBooking(desk, { guest: guest(), source: "WALK_IN", checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
    await fo.checkIn(desk, booking.id, { idType: "DL", idNumber: "1" });
    const extra = await fo.postCharge(desk, folio.id, { kind: "EXTRA", description: "Laundry", amount: "400" });
    const req = await fo.requestDiscount(desk, folio.id, "100", "Regular guest");
    expect((await fo.folioSummary(prisma, folio.id)).charges.toString()).toBe("400"); // nothing yet
    await decide(owner, req.id, "APPROVED", "");
    expect((await fo.folioSummary(prisma, folio.id)).charges.toString()).toBe("300");
    const v = await fo.requestLineVoid(desk, extra.id, "Charged by mistake");
    await decide(owner, v.id, "APPROVED", "");
    expect((await fo.folioSummary(prisma, folio.id)).charges.toString()).toBe("-100"); // 400 - 100 - 400, original lines all still visible
    expect(await prisma.folioLine.count({ where: { folioId: folio.id } })).toBe(3);
    await expect(fo.requestLineVoid(desk, extra.id, "again")).rejects.toThrow(/already reversed/);
  });
});

describe("corporate billing", () => {
  it("bills to the company within its credit limit and refuses beyond it", async () => {
    await freshShift();
    const corp = await prisma.corporateAccount.create({ data: { name: "Credit Co " + RUN, creditLimit: "2000" } });
    const mk = async (suffix: string) => {
      const room = await prisma.room.create({ data: { number: `${RUN}-C${suffix}`, typeId } });
      const b = await fo.createBooking(desk, { guest: guest(), source: "CORPORATE", corporateId: corp.id, checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
      await fo.checkIn(desk, b.booking.id, { idType: "ID", idNumber: "1" });
      return b;
    };
    const one = await mk("1");
    await fo.checkOut(desk, one.booking.id, []); // 1500 owed, limit 2000
    expect((await fo.corporateOutstanding(prisma, corp.id)).toFixed(2)).toBe("1500.00");
    const two = await mk("2");
    await expect(fo.checkOut(desk, two.booking.id, [])).rejects.toThrow(/credit limit/);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: two.booking.id } })).status).toBe("CHECKED_IN"); // nothing half-done
  });
});

describe("confirmations and the internet", () => {
  afterAll(() => setProbe(null));
  it("a WhatsApp confirmation is queued with the booking, held while offline, and sent once online", async () => {
    const room = await prisma.room.create({ data: { number: `${RUN}-W1`, typeId } });
    const g = guest("WA Guest");
    const { booking } = await fo.createBooking(desk, { guest: g, source: "DIRECT", checkIn: day(100), checkOut: day(101), roomIds: [room.id] });
    const q = await prisma.outbox.findUniqueOrThrow({ where: { dedupeKey: `wa:confirm:${booking.id}` } });
    expect(q.status).toBe("PENDING");
    setProbe(async () => false);
    await checkInternet({ force: true });
    expect((await processOutbox({ kinds: ["WHATSAPP"] })).skipped).toBe(-1);
    expect((await prisma.outbox.findUniqueOrThrow({ where: { id: q.id } })).status).toBe("PENDING");
    setProbe(async () => true);
    await checkInternet({ force: true });
    await processOutbox({ kinds: ["WHATSAPP"] });
    expect((await prisma.outbox.findUniqueOrThrow({ where: { id: q.id } })).status).toBe("SENT");
    expect(await prisma.mockExternal.count({ where: { system: "whatsapp", target: g.phone } })).toBe(1);
  });
});
