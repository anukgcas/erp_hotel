import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { decide } from "@/core/approvals";
import { setSetting } from "@/core/settings";
import { explainAlert, acceptAlert } from "@/core/alerts";
import { addDays, d, iso, todayStr } from "@/core/dates";
import { processOutbox } from "@/core/outbox";
import { checkInternet, setProbe } from "@/core/connectivity";
import { saveAttachment } from "@/core/files";
import { fo, ota, stock, hk, maint, rest, bar, oversight } from "@/modules";
import { makeUser } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase();
const today = () => d(todayStr());
const day = (n: number) => iso(addDays(today(), n));
// Bar days are unique per date and the test database persists, so each run uses its own far-future dates.
const BASE = 3000 + (Math.floor(Date.now() / 1000) % 2000000) * 10;
const bd = (n: number) => day(BASE + n);
const phone = () => "97" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
const guest = (n = "G " + RUN) => ({ name: n, phone: phone() });
const cash = (amount: string) => ({ method: "CASH" as const, amount });
let u: Record<string, any> = {};
let typeId: string;

async function freshShift(desk: string, who: any) {
  await prisma.cashShift.updateMany({ where: { desk, status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
  return fo.openShift(who, desk, "0");
}
async function checkedInRoom(num: string, extra: object = {}) {
  const room = await prisma.room.create({ data: { number: `${RUN}-${num}`, typeId } });
  const b = await fo.createBooking(u.desk, { guest: guest(), source: "WALK_IN", checkIn: day(0), checkOut: day(1), roomIds: [room.id], ...extra });
  await fo.checkIn(u.desk, b.booking.id, { idType: "ID", idNumber: "1" });
  return { room, ...b };
}

beforeAll(async () => {
  u.desk = await makeUser("op_desk", ["front_desk"]);
  u.owner = await makeUser("op_owner", ["owner"]);
  u.owner2 = await makeUser("op_owner2", ["owner"]);
  u.hkStaff = await makeUser("op_hks", ["housekeeping_staff"]);
  u.hkSup = await makeUser("op_hksup", ["housekeeping_supervisor"]);
  u.tech = await makeUser("op_tech", ["maintenance_technician"]);
  u.maint = await makeUser("op_maint", ["maintenance_incharge"]);
  u.bar = await makeUser("op_bar", ["bar_staff"]);
  u.bar2 = await makeUser("op_bar2", ["bar_staff"]);
  u.store = await makeUser("op_store", ["store_keeper"]);
  u.waiter = await makeUser("op_waiter", ["waiter", "restaurant_supervisor"]);
  const t = await prisma.roomType.create({ data: { code: "O" + RUN, name: "Ops " + RUN, baseRate: "2000.00" } });
  typeId = t.id;
  await setSetting(null, "tax.rates", []);
  for (const k of ["liquor.serving_start", "liquor.serving_end", "liquor.min_age", "liquor.dry_days", "liquor.variance_tolerance_ml", "maintenance.spend_limit", "ota.stale_minutes"]) await setSetting(null, k, k === "liquor.dry_days" ? [] : null);
  await prisma.barDay.updateMany({ where: { status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
  await prisma.menuItem.updateMany({ data: { active: false } }); // isolate the bar from earlier test data
});
afterAll(() => setProbe(null));

// ===================================================================== Online Booking Manager
describe("online booking manager", () => {
  let chA: any, chB: any, r1: any, r2: any;
  beforeAll(async () => {
    r1 = await prisma.room.create({ data: { number: `${RUN}-OT1`, typeId } });
    r2 = await prisma.room.create({ data: { number: `${RUN}-OT2`, typeId } });
    // other rooms of this type from earlier tests are fine: we compare before/after
    chA = await prisma.channel.create({ data: { code: "A" + RUN, name: "Site A " + RUN, roomMaps: { create: [{ roomTypeId: typeId, externalRoomId: "STD" }] } } });
    chB = await prisma.channel.create({ data: { code: "B" + RUN, name: "Site B " + RUN, roomMaps: { create: [{ roomTypeId: typeId, externalRoomId: "STD-B" }] } } });
  });

  it("a sale anywhere lowers the number on offer on every website, and updates are queued then delivered", async () => {
    const before = await ota.offerFor(prisma, chA.id, typeId, d(day(120)));
    await fo.createBooking(u.desk, { guest: guest(), source: "DIRECT", checkIn: day(120), checkOut: day(122), roomTypeId: typeId });
    for (const ch of [chA, chB]) {
      const q = await prisma.outbox.findFirst({ where: { kind: "OTA_PUSH", target: ch.code, status: "PENDING" } });
      expect(q).not.toBeNull();
    }
    await processOutbox({ kinds: ["OTA_PUSH"] });
    const pushed = await prisma.mockExternal.findMany({ where: { system: "ota", direction: "OUT", target: chB.code }, orderBy: { id: "desc" } });
    const items = pushed[0].payload as any[];
    const first = items.find((i) => i.date === day(120));
    expect(first.available).toBe(before.available - 1);
    expect(first.externalRoomId).toBe("STD-B");
  });

  it("closing sales and changing a price are applied, pushed, and logged with who did it", async () => {
    await ota.setChannelInventory(u.owner, { channelId: chA.id, roomTypeId: typeId, from: day(130), to: day(131), closed: true, rate: "3100.00" });
    const o = await ota.offerFor(prisma, chA.id, typeId, d(day(130)));
    expect(o).toMatchObject({ available: 0, closed: true, rate: "3100.00" });
    const other = await ota.offerFor(prisma, chB.id, typeId, d(day(130)));
    expect(other.closed).toBe(false); // only the chosen website is closed
    const hist = await prisma.channelRateChange.findMany({ where: { channelId: chA.id, roomTypeId: typeId } });
    expect(hist).toHaveLength(2);
    expect(hist[0].changedByName).toBe(u.owner.name);
    await expect(prisma.$executeRawUnsafe(`DELETE FROM "ChannelRateChange"`)).rejects.toThrow(/append-only/);
    await expect(ota.setChannelInventory(u.owner, { channelId: chA.id, roomTypeId: typeId, from: day(130), to: day(131), rate: "abc" })).rejects.toThrow(/amount/);
  });

  it("online bookings, changes and cancellations land on the same booking; a clash becomes an alert, never a double sale", async () => {
    const ev = (over: object) => prisma.mockExternal.create({ data: { system: "ota", direction: "IN", target: chA.code, kind: "BOOKING", payload: { type: "NEW", externalRef: "EXT-" + RUN, externalRoomId: "STD", guest: { name: "Online Guest", phone: phone() }, checkIn: day(140), checkOut: day(142), rooms: 1, ...over } } });
    await ev({});
    const r = await ota.pullOtaBookings();
    expect(r.created).toBeGreaterThanOrEqual(1);
    const bk = await prisma.booking.findFirstOrThrow({ where: { channelId: chA.id, externalRef: "EXT-" + RUN } });
    expect(bk.source).toBe("OTA");
    expect(await prisma.folio.count({ where: { bookingId: bk.id } })).toBe(1);
    await ota.pullOtaBookings(); // nothing new: idempotent
    expect(await prisma.booking.count({ where: { channelId: chA.id, externalRef: "EXT-" + RUN } })).toBe(1);
    await ev({ type: "MODIFY", checkOut: day(143) });
    await ota.pullOtaBookings();
    expect(iso((await prisma.booking.findUniqueOrThrow({ where: { id: bk.id } })).checkOut)).toBe(day(143));
    await ev({ type: "CANCEL" });
    await ota.pullOtaBookings();
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: bk.id } })).status).toBe("CANCELLED");
    // a booking for a date when every room of the type is taken
    const total = await prisma.room.count({ where: { typeId, active: true } });
    for (let i = 0; i < total; i++) await fo.createBooking(u.desk, { guest: guest(), source: "DIRECT", checkIn: day(150), checkOut: day(151), roomTypeId: typeId });
    await ev({ externalRef: "FULL-" + RUN, checkIn: day(150), checkOut: day(151) });
    const res = await ota.pullOtaBookings();
    expect(res.conflicts).toBeGreaterThanOrEqual(1);
    expect(await prisma.booking.count({ where: { externalRef: "FULL-" + RUN } })).toBe(0);
    expect(await prisma.alert.count({ where: { type: "OTA_CONFLICT", dedupeKey: { contains: "FULL-" + RUN } } })).toBe(1);
  });

  it("when a website is unreachable, updates wait, retry with the latest data, and a stale warning is raised", async () => {
    await fo.createBooking(u.desk, { guest: guest(), source: "DIRECT", checkIn: day(160), checkOut: day(161), roomTypeId: typeId });
    await setSetting(null, "dev.mock_ota_down", "true");
    await prisma.outbox.updateMany({ where: { kind: "OTA_PUSH", target: chA.code, status: "PENDING" }, data: { nextAttemptAt: new Date(0) } });
    const r = await processOutbox({ kinds: ["OTA_PUSH"] });
    expect(r.failed).toBeGreaterThan(0);
    const st = (await ota.channelStatus()).find((s) => s.channel.id === chA.id)!;
    expect(st.pending).toBeGreaterThan(0);
    expect(st.lastError).toMatch(/unreachable/);
    await setSetting(null, "ota.stale_minutes", 1);
    await prisma.outbox.updateMany({ where: { kind: "OTA_PUSH", target: chA.code, status: "PENDING" }, data: { createdAt: new Date(Date.now() - 600_000) } });
    expect(await ota.checkStaleChannels()).toBeGreaterThan(0);
    expect(await prisma.alert.count({ where: { type: "OTA_STALE", entityId: chA.code } })).toBeGreaterThan(0);
    await setSetting(null, "dev.mock_ota_down", "");
    await setSetting(null, "ota.stale_minutes", null);
    await prisma.outbox.updateMany({ where: { kind: "OTA_PUSH", status: "PENDING" }, data: { nextAttemptAt: new Date(0) } });
    await processOutbox({ kinds: ["OTA_PUSH"] });
    expect((await ota.channelStatus()).find((s) => s.channel.id === chA.id)!.pending).toBe(0);
  });
});

// ===================================================================== Housekeeping
describe("housekeeping", () => {
  const png = { type: "image/png", size: 4, bytes: async () => new Uint8Array([137, 80, 78, 71]) };

  it("checkout -> assign -> checklist with required photos -> inspection -> only then the desk sees the room ready", async () => {
    await freshShift("FRONT_DESK", u.desk);
    const { room, booking } = await checkedInRoom("H1");
    await fo.checkOut(u.desk, booking.id, [cash("2000")]);
    const task = await prisma.hkTask.findFirstOrThrow({ where: { roomId: room.id, type: "CHECKOUT_CLEAN" } });
    expect((await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).hkStatus).toBe("DIRTY");
    await expect(hk.startTask(u.hkStaff, task.id)).rejects.toThrow(/assigned to someone else/);
    await hk.assignTask(u.hkSup, task.id, u.hkStaff.id);
    await hk.startTask(u.hkStaff, task.id);
    expect((await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).hkStatus).toBe("CLEANING");
    await expect(hk.completeTask(u.hkStaff, task.id)).rejects.toThrow(/Tick every step/);
    for (let i = 0; i < 7; i++) await hk.tickChecklist(u.hkStaff, task.id, i, true);
    await expect(hk.completeTask(u.hkStaff, task.id)).rejects.toThrow(/photo is required/);
    for (const i of [1, 6]) { const a = await saveAttachment(u.hkStaff, "HkTask", task.id, png); await hk.attachChecklistPhoto(task.id, i, a.id); }
    await hk.completeTask(u.hkStaff, task.id);
    expect((await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).hkStatus).toBe("INSPECTION"); // not ready yet
    // the desk cannot put a guest in it
    const b2 = await fo.createBooking(u.desk, { guest: guest(), source: "WALK_IN", checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
    await expect(fo.checkIn(u.desk, b2.booking.id, { idType: "ID", idNumber: "1" })).rejects.toThrow(/not ready/);
    await expect(hk.inspectTask(u.hkStaff, task.id, true)).rejects.toThrow(/own work/);
    await expect(hk.inspectTask(u.hkSup, task.id, false, "")).rejects.toThrow(/redone/);
    await hk.inspectTask(u.hkSup, task.id, true, "Good");
    expect((await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).hkStatus).toBe("READY");
    await fo.checkIn(u.desk, b2.booking.id, { idType: "ID", idNumber: "1" });
  });

  it("rejects non-photo uploads", async () => {
    await expect(saveAttachment(u.hkStaff, "HkTask", "x", { type: "application/pdf", size: 3, bytes: async () => new Uint8Array(3) })).rejects.toThrow(/JPG/);
  });

  it("blind occupancy count: mismatches with the front desk are flagged the same day, both directions", async () => {
    const { room: used } = await checkedInRoom("H2");                              // desk: occupied
    const empty = await prisma.room.create({ data: { number: `${RUN}-H3`, typeId } }); // desk: vacant
    const sheet = await hk.countSheet();
    expect(sheet[0]).not.toHaveProperty("occupied"); // the sheet shows nothing about the desk's records
    const session = Math.floor(Math.random() * 1e8);
    const entries = sheet.map((r) => ({ roomId: r.id, occupied: r.id === empty.id })); // HK says: H3 occupied, H2 empty, others empty
    await expect(hk.submitOccupancyCount(u.hkStaff, todayStr(), session, entries.slice(1))).rejects.toThrow(/every room/);
    const mism = await hk.submitOccupancyCount(u.hkStaff, todayStr(), session, entries);
    expect(mism).toContainEqual({ room: empty.number, kind: "USED_NOT_RECORDED" });
    expect(mism).toContainEqual({ room: used.number, kind: "RECORDED_NOT_USED" });
    const a = await prisma.alert.findFirstOrThrow({ where: { type: "HK_MISMATCH", entityId: empty.number } });
    expect(a.severity).toBe("HIGH");
    await expect(hk.submitOccupancyCount(u.hkStaff, todayStr(), session, entries)).rejects.toThrow(/already been submitted/);
  });

  it("linen: what is out at the laundry is tracked and cannot go negative", async () => {
    const li = await prisma.linenItem.create({ data: { name: "Sheets " + RUN } });
    await hk.moveLinen(u.hkSup, li.id, "SENT", 10);
    await hk.moveLinen(u.hkSup, li.id, "RETURNED", 4);
    await hk.moveLinen(u.hkSup, li.id, "DAMAGED", 1);
    expect(await hk.linenOutstanding(prisma, li.id)).toBe(5);
    await expect(hk.moveLinen(u.hkSup, li.id, "RETURNED", 6)).rejects.toThrow(/more than is out/);
    await expect(hk.moveLinen(u.hkSup, li.id, "SENT", 0)).rejects.toThrow();
  });

  it("daily list: occupied rooms and public areas get tasks, once", async () => {
    await prisma.publicArea.upsert({ where: { name: "Lobby " + RUN }, create: { name: "Lobby " + RUN }, update: {} });
    const n1 = await hk.generateDailyTasks(u.hkSup);
    const n2 = await hk.generateDailyTasks(u.hkSup);
    expect(n1).toBeGreaterThan(0);
    expect(n2).toBe(0);
  });
});

// ===================================================================== Maintenance
describe("maintenance tickets", () => {
  it("a fault taking a room off sale blocks bookings until the reporter confirms the fix", async () => {
    const room = await prisma.room.create({ data: { number: `${RUN}-M1`, typeId } });
    const t = await maint.createTicket(u.desk, { title: "AC not cooling", roomId: room.id, offSale: true });
    await expect(fo.createBooking(u.desk, { guest: guest(), source: "DIRECT", checkIn: day(2), checkOut: day(3), roomIds: [room.id] })).rejects.toThrow(/not free/);
    await maint.assignTicket(u.maint, t.id, u.tech.id, new Date(Date.now() + 86400000).toISOString());
    await expect(maint.startWork(u.maint, t.id)).rejects.toThrow(/assigned technician/);
    await maint.startWork(u.tech, t.id);
    expect(await maint.recordWork(u.tech, t.id, { workDone: "Regassed", cost: "800" })).toBe("FIXED");
    await expect(maint.confirmFix(u.tech, t.id, { accept: true })).rejects.toThrow(/reported/);
    await maint.confirmFix(u.desk, t.id, { accept: true });
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("CLOSED");
    await fo.createBooking(u.desk, { guest: guest(), source: "DIRECT", checkIn: day(2), checkOut: day(3), roomIds: [room.id] }); // back on sale
  });
  it("cannot take an occupied room off sale", async () => {
    const { room } = await checkedInRoom("M2");
    await expect(maint.createTicket(u.desk, { title: "Leak", roomId: room.id, offSale: true })).rejects.toThrow(/occupied or booked today/);
  });
  it("spending at or above the admin's limit needs approval before the ticket counts as fixed", async () => {
    await setSetting(null, "maintenance.spend_limit", 1000);
    const t = await maint.createTicket(u.desk, { title: "Pump", location: "Basement" });
    await maint.assignTicket(u.maint, t.id, u.tech.id);
    await maint.startWork(u.tech, t.id);
    expect(await maint.recordWork(u.tech, t.id, { workDone: "New pump", cost: "1500" })).toBe("PENDING_APPROVAL");
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("IN_PROGRESS");
    const req = await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: t.id, actionType: "maintenance.spend" } });
    await decide(u.owner, req.id, "APPROVED", "");
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("FIXED");
    await setSetting(null, "maintenance.spend_limit", null);
  });
  it("needs a place and a description", async () => {
    await expect(maint.createTicket(u.desk, { title: "x" })).rejects.toThrow(/where/);
  });
});

// ===================================================================== Restaurant, QR and bar
describe("restaurant, QR ordering and bar", () => {
  let whisky: any, soda: any, table: any, tableBar: any, food: any, drink: any, beer: any;
  const png = { type: "image/png", size: 1, bytes: async () => new Uint8Array(1) };

  beforeAll(async () => {
    const cat = await prisma.itemCategory.upsert({ where: { code: "LIQ" }, create: { code: "LIQ", name: "Liquor" }, update: {} });
    const mlU = await prisma.unit.upsert({ where: { code: "ml" }, create: { code: "ml", name: "Millilitre" }, update: {} });
    const pcs = await prisma.unit.upsert({ where: { code: "pcs" }, create: { code: "pcs", name: "Pieces" }, update: {} });
    whisky = await prisma.item.create({ data: { code: "W" + RUN, name: "Whisky " + RUN, categoryId: cat.id, unitId: mlU.id, isLiquor: true, cost: "0.50" } });
    beer = await prisma.item.create({ data: { code: "B" + RUN, name: "Beer " + RUN, categoryId: cat.id, unitId: pcs.id, isLiquor: true, cost: "150" } });
    await stock.setLiquorSpec(u.store, whisky.id, "750", "400", "1.0");
    table = await prisma.diningTable.create({ data: { outlet: "REST", name: "T" + RUN, seats: 4 } });
    tableBar = await prisma.diningTable.create({ data: { outlet: "BAR", name: "BT" + RUN, seats: 4 } });
    food = await prisma.menuItem.create({ data: { outlet: "REST", category: "Mains", name: "Paneer " + RUN, price: "250.00", taxKind: "food" } });
    drink = await prisma.menuItem.create({ data: { outlet: "BAR", category: "Whisky", name: "Whisky 60ml " + RUN, price: "300.00", taxKind: "bar", isLiquor: true, stockItemId: whisky.id, pourMl: "60" } });
    await prisma.menuItem.create({ data: { outlet: "BAR", category: "Beer", name: "Beer " + RUN, price: "200.00", taxKind: "bar", isLiquor: true, stockItemId: beer.id } });
    await stock.receiveStock(u.store, whisky.id, "WAREHOUSE", "9000", "OPENING");
    await stock.receiveStock(u.store, whisky.id, "BAR", "1800", "OPENING");
    await stock.receiveStock(u.store, beer.id, "BAR", "24", "OPENING");
    await prisma.barDay.updateMany({ where: { status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
  });

  it("weighing: open bottle ml comes from weight, density and empty bottle weight; impossible weights are refused", () => {
    const spec = { bottleSizeMl: "750", emptyWeightG: "400", densityGPerMl: "0.94" };
    expect(stock.weightToMl("752.9", spec).toString()).toBe("375.4"); // (752.9-400)/0.94
    expect(() => stock.weightToMl("1500", spec)).toThrow(/more than a full bottle/);
    expect(() => stock.weightToMl("300", spec)).toThrow(/below the empty bottle/);
  });

  it("stocked drinks cannot be served until the bar day is opened", async () => {
    const o = await rest.placeOrder(u.bar, { outlet: "BAR", tableId: tableBar.id, source: "STAFF", lines: [{ menuItemId: drink.id, qty: 1 }] });
    await expect(rest.confirmOrder(u.bar, o.id, { ageVerified: true })).rejects.toThrow(/Open the bar day/);
    await rest.cancelPendingOrder(u.bar, o.id, "test");
  });

  it("opening check, sales, free drink, closing weigh-in: the unexplained 60 ml is found and flagged", async () => {
    // spec for the test: density 1.0 so ml = weight - 400
    const open = await bar.openBarDay(u.bar, [
      { itemId: whisky.id, sealedUnits: "2", openWeightsG: ["700"] }, // 2*750 + 300 = 1800 ml
      { itemId: beer.id, sealedUnits: "24" },
    ], bd(0));
    expect(open.diffs).toEqual([]); // matches the books
    expect(await bar.openBarDay(u.bar, [], bd(1)).catch((e) => e.message)).toMatch(/Count every item|already open/);

    // 10 whisky pours of 60 ml = 600 ml, 3 beers
    const order = await rest.placeOrder(u.bar, { outlet: "BAR", tableId: tableBar.id, source: "STAFF", lines: [{ menuItemId: drink.id, qty: 10 }] });
    await rest.confirmOrder(u.bar, order.id, { ageVerified: true });
    const beerMenu = await prisma.menuItem.findFirstOrThrow({ where: { stockItemId: beer.id } });
    const o2 = await rest.placeOrder(u.bar, { outlet: "BAR", source: "STAFF", lines: [{ menuItemId: beerMenu.id, qty: 3 }] });
    await rest.confirmOrder(u.bar, o2.id, { ageVerified: true });
    expect((await stock.onHand(prisma, whisky.id, "BAR")).toString()).toBe("1200");

    // a free drink needs approval, and the day cannot close until it is decided
    const req = await bar.requestAdjustment(u.bar, "FREE", whisky.id, "30", "Owner's guest");
    expect((await stock.onHand(prisma, whisky.id, "BAR")).toString()).toBe("1200"); // not yet
    const day0 = (await bar.currentBarDay())!;
    await expect(bar.closeBarDay(u.bar, day0.id, [{ itemId: whisky.id, sealedUnits: "1" }, { itemId: beer.id, sealedUnits: "21" }])).rejects.toThrow(/waiting for approval/);
    await decide(u.owner, req.id, "APPROVED", "");
    expect((await stock.onHand(prisma, whisky.id, "BAR")).toString()).toBe("1170");

    // expected closing: 1800 - 600 sold - 30 free = 1170. Weighed: 1 sealed (750) + open 760 g -> 360 ml = 1110. Missing 60 ml.
    // (the story from the PRD: sales say X, weights show more gone -> flagged)
    const res = await bar.closeBarDay(u.bar, day0.id, [{ itemId: whisky.id, sealedUnits: "1", openWeightsG: ["760"] }, { itemId: beer.id, sealedUnits: "21" }]);
    const w = res.flagged.find((f) => f.itemId === whisky.id)!;
    expect(w.variance.toString()).toBe("-60");
    expect(res.flagged.find((f) => f.itemId === beer.id)).toBeUndefined(); // beer matches exactly
    const rep = await bar.barReport(day0.id);
    const line = rep.rows.find((r) => r.itemId === whisky.id)!;
    expect([line.opening, line.sold, line.freeOut, line.expected, line.counted, line.variance].map((x) => x.toString())).toEqual(["1800", "600", "30", "1170", "1110", "-60"]);
    expect(rep.billed.toString()).toBe(new Decimal(10 * 300 + 3 * 200).toString());
    expect(await prisma.alert.count({ where: { type: "BAR_VARIANCE", dedupeKey: `bar-var:${day0.id}:${whisky.id}` } })).toBe(1);
    // books are aligned with the count only after approval
    expect((await stock.onHand(prisma, whisky.id, "BAR")).toString()).toBe("1170");
    await decide(u.owner, res.requestId!, "APPROVED", "Accepted");
    expect((await stock.onHand(prisma, whisky.id, "BAR")).toString()).toBe("1110");
    await expect(prisma.$executeRawUnsafe(`UPDATE "BarVarianceLine" SET variance = 0`)).rejects.toThrow(/append-only/);

    // next morning must open at last night's closing figure
    const next = await bar.openBarDay(u.bar, [{ itemId: whisky.id, sealedUnits: "1", openWeightsG: ["700"] }, { itemId: beer.id, sealedUnits: "21" }], bd(1));
    expect(next.diffs.join()).toMatch(/Whisky/); // 1050 found vs 1110 expected: flagged
    await prisma.barDay.update({ where: { id: next.day.id }, data: { status: "CLOSED", closedAt: new Date() } });
  });

  it("warehouse -> bar transfer needs both sides; a short delivery is flagged", async () => {
    const t = await stock.sendTransfer(u.store, [{ itemId: whisky.id, qty: "3000" }]);
    expect((await stock.onHand(prisma, whisky.id, "TRANSIT")).toString()).toBe("3000");
    const line = await prisma.stockTransferLine.findFirstOrThrow({ where: { transferId: t.id } });
    await expect(stock.receiveTransfer(u.store, t.id, [{ lineId: line.id, qty: "3000" }])).rejects.toThrow(/cannot confirm/);
    const before = await stock.onHand(prisma, whisky.id, "BAR");
    expect(await stock.receiveTransfer(u.bar2, t.id, [{ lineId: line.id, qty: "2900" }])).toBe("DISCREPANCY");
    expect((await stock.onHand(prisma, whisky.id, "BAR")).minus(before).toString()).toBe("2900");
    expect((await stock.onHand(prisma, whisky.id, "TRANSIT")).toString()).toBe("0");
    expect(await prisma.alert.count({ where: { type: "TRANSFER_MISMATCH", entityId: t.id } })).toBe(1);
    await expect(stock.sendTransfer(u.store, [{ itemId: whisky.id, qty: "99999999" }])).rejects.toThrow(/Warehouse has only/);
  });

  describe("liquor rules from admin settings", () => {
    let dayId: string;
    beforeAll(async () => {
      const b = await bar.openBarDay(u.bar, [{ itemId: whisky.id, sealedUnits: "3", openWeightsG: [] }, { itemId: beer.id, sealedUnits: "21" }], bd(2)).catch(() => null);
      dayId = b?.day.id ?? "";
      if (!dayId) await prisma.barDay.updateMany({ where: { status: "CLOSED", date: d(bd(2)) }, data: { status: "OPEN", closedAt: null } });
    });
    const order = () => rest.placeOrder(u.bar, { outlet: "BAR", source: "STAFF", lines: [{ menuItemId: drink.id, qty: 1 }] });
    afterAll(async () => {
      for (const k of ["liquor.serving_start", "liquor.serving_end", "liquor.min_age"]) await setSetting(null, k, null);
      await setSetting(null, "liquor.dry_days", []);
      await prisma.barDay.updateMany({ where: { status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
    });
    it("age check, dry days and serving hours block service; with no rules set nothing is blocked", async () => {
      await prisma.barDay.updateMany({ where: { status: "CLOSED", date: d(bd(2)) }, data: { status: "OPEN", closedAt: null } });
      await prisma.barDay.upsert({ where: { date: d(bd(2)) }, create: { date: d(bd(2)), openedById: u.bar.id }, update: { status: "OPEN" } });
      let o = await order(); await rest.confirmOrder(u.bar, o.id); // no rules: fine even without age confirmation
      await setSetting(null, "liquor.min_age", 21);
      o = await order();
      await expect(rest.confirmOrder(u.bar, o.id, { ageVerified: false })).rejects.toThrow(/at least 21/);
      await rest.confirmOrder(u.bar, o.id, { ageVerified: true });
      await setSetting(null, "liquor.dry_days", [todayStr()]);
      o = await order();
      await expect(rest.confirmOrder(u.bar, o.id, { ageVerified: true })).rejects.toThrow(/dry day/);
      await setSetting(null, "liquor.dry_days", []);
      await setSetting(null, "liquor.serving_start", "00:00"); await setSetting(null, "liquor.serving_end", "00:01");
      await expect(rest.confirmOrder(u.bar, o.id, { ageVerified: true })).rejects.toThrow(/served only between/);
      await setSetting(null, "liquor.serving_start", "00:00"); await setSetting(null, "liquor.serving_end", "23:59");
      await rest.confirmOrder(u.bar, o.id, { ageVerified: true });
    });
  });

  describe("rooftop restaurant and QR", () => {
    beforeAll(async () => { await setSetting(null, "tax.rates", [{ name: "Food (test)", ratePct: 5, appliesTo: "food" }]); });
    afterAll(async () => { await setSetting(null, "tax.rates", []); });

    it("a guest orders from a table QR; staff confirm; the kitchen moves it along; the bill is settled with split payments", async () => {
      await freshShift("REST", u.waiter);
      const qr = await rest.ensureQr("TABLE", table.id);
      expect((await rest.ensureQr("TABLE", table.id)).token).toBe(qr.token); // stable
      const o = await rest.placeOrder(null, { outlet: "REST", tableId: table.id, source: "GUEST_QR", lines: [{ menuItemId: food.id, qty: 2 }], guestNote: "less spicy" });
      expect(o.status).toBe("PENDING_CONFIRM");
      await expect(rest.setOrderStatus(u.waiter, o.id, "PREPARING")).rejects.toThrow();
      await rest.confirmOrder(u.waiter, o.id);
      for (const s of ["PREPARING", "READY", "SERVED"] as const) await rest.setOrderStatus(u.waiter, o.id, s);
      const s = await rest.billSummary(prisma, o.billId!);
      expect(s.net.toString()).toBe("500");
      expect(s.tax.toString()).toBe("25"); // 5% from the admin tax setting
      expect(s.total.toString()).toBe("525");
      await expect(rest.settleBill(u.waiter, s.bill.id, [cash("500")])).rejects.toThrow(/add up to ₹500.00 but the bill is ₹525.00/);
      await rest.settleBill(u.waiter, s.bill.id, [cash("300"), { method: "UPI", amount: "225", reference: "UPI9" }]);
      expect((await prisma.bill.findUniqueOrThrow({ where: { id: s.bill.id } })).status).toBe("SETTLED");
      const tbl = (await rest.tableStatuses("REST")).find((t) => t.table.id === table.id)!;
      expect(tbl.status).toBe("FREE");
    });

    it("sold-out items are refused; guests cannot flood the kitchen; bad quantities are refused", async () => {
      await prisma.menuItem.update({ where: { id: food.id }, data: { soldOut: true } });
      await expect(rest.placeOrder(null, { outlet: "REST", tableId: table.id, source: "GUEST_QR", lines: [{ menuItemId: food.id, qty: 1 }] })).rejects.toThrow(/sold out/);
      await prisma.menuItem.update({ where: { id: food.id }, data: { soldOut: false } });
      await expect(rest.placeOrder(null, { outlet: "REST", tableId: table.id, source: "GUEST_QR", lines: [{ menuItemId: food.id, qty: 999 }] })).rejects.toThrow(/1 to 20/);
      const t2 = await prisma.diningTable.create({ data: { outlet: "REST", name: "F" + RUN } });
      for (let i = 0; i < 3; i++) await rest.placeOrder(null, { outlet: "REST", tableId: t2.id, source: "GUEST_QR", lines: [{ menuItemId: food.id, qty: 1 }] });
      await expect(rest.placeOrder(null, { outlet: "REST", tableId: t2.id, source: "GUEST_QR", lines: [{ menuItemId: food.id, qty: 1 }] })).rejects.toThrow(/still waiting/);
    });

    it("room QR orders are accepted only while the room is checked in, and go onto the room bill", async () => {
      await freshShift("FRONT_DESK", u.desk);
      const room = await prisma.room.create({ data: { number: `${RUN}-Q1`, typeId } });
      await expect(rest.placeOrder(null, { outlet: "REST", roomId: room.id, source: "GUEST_QR", lines: [{ menuItemId: food.id, qty: 1 }] })).rejects.toThrow(/only while the room is checked in/);
      const b = await fo.createBooking(u.desk, { guest: guest(), source: "WALK_IN", checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
      await fo.checkIn(u.desk, b.booking.id, { idType: "ID", idNumber: "1" });
      const o = await rest.placeOrder(null, { outlet: "REST", roomId: room.id, source: "GUEST_QR", lines: [{ menuItemId: food.id, qty: 2 }] });
      await rest.confirmOrder(u.waiter, o.id);
      const lines = await prisma.folioLine.findMany({ where: { folioId: b.folio.id } });
      expect(lines).toHaveLength(1);
      expect([lines[0].kind, lines[0].amount.toString(), lines[0].taxAmount.toString()]).toEqual(["FOOD", "500", "25"]);
      // cancelling a confirmed order needs approval, reverses the bill line, and keeps both visible
      const req = await rest.requestOrderCancel(u.waiter, o.id, "Guest changed mind");
      expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("RECEIVED");
      await decide(u.owner, req.id, "APPROVED", "");
      expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("CANCELLED");
      expect((await fo.folioSummary(prisma, b.folio.id)).grand.toString()).toBe("0");
      expect(await prisma.folioLine.count({ where: { folioId: b.folio.id } })).toBe(2);
    });

    it("a bar bill can be added to a room bill; tables can be moved and bills merged without deleting anything", async () => {
      await freshShift("FRONT_DESK", u.desk);
      const { room, folio } = await checkedInRoom("Q2");
      const t3 = await prisma.diningTable.create({ data: { outlet: "REST", name: "M3" + RUN } });
      const t4 = await prisma.diningTable.create({ data: { outlet: "REST", name: "M4" + RUN } });
      const o1 = await rest.placeOrder(u.waiter, { outlet: "REST", tableId: t3.id, source: "STAFF", lines: [{ menuItemId: food.id, qty: 1 }] });
      const o2 = await rest.placeOrder(u.waiter, { outlet: "REST", tableId: t4.id, source: "STAFF", lines: [{ menuItemId: food.id, qty: 1 }] });
      await rest.confirmOrder(u.waiter, o1.id); await rest.confirmOrder(u.waiter, o2.id);
      await expect(rest.moveBill(u.waiter, o1.billId!, t4.id)).rejects.toThrow(/Merge/);
      await rest.mergeBills(u.waiter, o2.billId!, o1.billId!);
      expect((await prisma.bill.findUniqueOrThrow({ where: { id: o2.billId! } })).status).toBe("MERGED");
      expect((await rest.billSummary(prisma, o1.billId!)).net.toString()).toBe("500");
      await rest.postBillToRoom(u.waiter, o1.billId!, room.id);
      expect((await prisma.bill.findUniqueOrThrow({ where: { id: o1.billId! } })).status).toBe("ROOM_POSTED");
      expect((await fo.folioSummary(prisma, folio.id)).charges.toString()).toBe("500");
      await expect(rest.postBillToRoom(u.waiter, o1.billId!, room.id)).rejects.toThrow(/already closed/);
    });

    it("a bill discount needs approval and appears as its own line", async () => {
      const t = await prisma.diningTable.create({ data: { outlet: "REST", name: "D" + RUN } });
      const o = await rest.placeOrder(u.waiter, { outlet: "REST", tableId: t.id, source: "STAFF", lines: [{ menuItemId: food.id, qty: 2 }] });
      await rest.confirmOrder(u.waiter, o.id);
      const req = await rest.requestBillDiscount(u.waiter, o.billId!, "100", "Loyal guest");
      expect((await rest.billSummary(prisma, o.billId!)).total.toString()).toBe("525");
      await decide(u.owner, req.id, "APPROVED", "");
      expect((await rest.billSummary(prisma, o.billId!)).total.toString()).toBe("425");
      await expect(prisma.$executeRawUnsafe(`DELETE FROM "BillAdjustment"`)).rejects.toThrow(/append-only/);
    });
  });
});

// ===================================================================== alerts, checks, outage, reports
describe("alerts and daily checks", () => {
  it("an alert stays open until someone explains it and a different senior person accepts", async () => {
    const a = await prisma.$transaction((tx) => import("@/core/alerts").then((m) => m.raiseAlert(tx, { type: "TEST", title: "Test alert " + RUN, dedupeKey: "test:" + RUN })));
    expect((await prisma.$transaction((tx) => import("@/core/alerts").then((m) => m.raiseAlert(tx, { type: "TEST", title: "dup", dedupeKey: "test:" + RUN })))).id).toBe(a.id); // no spam
    await expect(acceptAlert(u.owner, a.id)).rejects.toThrow(/explained/);
    await expect(explainAlert(u.desk, a.id, " ")).rejects.toThrow(/required/);
    await explainAlert(u.desk, a.id, "Counted wrong");
    await expect(acceptAlert(u.desk, a.id)).rejects.toThrow(/different person/);
    await acceptAlert(u.owner, a.id);
    expect((await prisma.alert.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("ACCEPTED");
  });

  it("daily checks find overstays, no-shows, overdue repairs and low stock", async () => {
    const room = await prisma.room.create({ data: { number: `${RUN}-C1`, typeId } });
    const b = await fo.createBooking(u.desk, { guest: guest("Late Guest"), source: "WALK_IN", checkIn: day(0), checkOut: day(1), roomIds: [room.id] });
    await fo.checkIn(u.desk, b.booking.id, { idType: "ID", idNumber: "1" });
    await prisma.booking.update({ where: { id: b.booking.id }, data: { checkIn: d(day(-3)), checkOut: d(day(-1)) } }); // simulate an old stay still in the house
    const t = await maint.createTicket(u.desk, { title: "Overdue job " + RUN, location: "Lobby" });
    await prisma.ticket.update({ where: { id: t.id }, data: { targetAt: new Date(Date.now() - 3600_000) } });
    const cat = await prisma.itemCategory.upsert({ where: { code: "GEN" }, create: { code: "GEN", name: "General" }, update: {} });
    const unit = await prisma.unit.upsert({ where: { code: "pcs" }, create: { code: "pcs", name: "Pieces" }, update: {} });
    const lowItem = await prisma.item.create({ data: { code: "L" + RUN, name: "Soap " + RUN, categoryId: cat.id, unitId: unit.id, reorderLevel: "50" } });
    await stock.receiveStock(u.store, lowItem.id, "WAREHOUSE", "10", "OPENING");
    const found = await oversight.runDailyChecks(u.owner);
    expect(found.some((f) => f.includes("Late Guest") && f.includes("past the planned check-out"))).toBe(true);
    expect(found.some((f) => f.includes("Overdue job " + RUN))).toBe(true);
    expect(found.some((f) => f.includes("Soap " + RUN) && f.includes("low"))).toBe(true);
    const again = await oversight.runDailyChecks(u.owner);
    expect(await prisma.alert.count({ where: { type: "TICKET_OVERDUE", entityId: t.id } })).toBe(1); // no duplicates on re-run
    expect(again.length).toBeGreaterThan(0);
  });

  it("a stay with no open bill is caught", async () => {
    const { booking, folio } = await checkedInRoom("C2");
    await prisma.folio.update({ where: { id: folio.id }, data: { status: "CLOSED" } });
    const found = await oversight.runDailyChecks(u.owner);
    expect(found.some((f) => f.includes(booking.ref) && f.includes("no open bill"))).toBe(true);
  });
});

describe("internet outage", () => {
  it("warns that travel websites are not updating, queues work, and lists exactly what to reconcile afterwards", async () => {
    const ch = await prisma.channel.create({ data: { code: "OUT" + RUN, name: "Outage Site " + RUN, roomMaps: { create: [{ roomTypeId: typeId, externalRoomId: "X" }] } } });
    setProbe(async () => false);
    const st = await checkInternet({ force: true });
    expect(st.online).toBe(false);
    const outage = await prisma.outage.findFirstOrThrow({ where: { endedAt: null }, orderBy: { startedAt: "desc" } });
    expect(await prisma.alert.count({ where: { type: "INTERNET_DOWN", entityId: outage.id } })).toBe(1);
    // front desk keeps working
    const bk = await fo.createBooking(u.desk, { guest: guest("Outage Guest"), source: "DIRECT", checkIn: day(300), checkOut: day(301), roomTypeId: typeId });
    await fo.changeBookingDates(u.desk, bk.booking.id, day(300), day(302));
    await ota.setChannelInventory(u.owner, { channelId: ch.id, roomTypeId: typeId, from: day(300), to: day(300), rate: "2999" });
    expect((await processOutbox()).skipped).toBe(-1); // nothing is sent while offline
    await expect(fo.recordPayment(await prisma.$transaction(async (tx) => tx) as any, u.desk, { folioId: bk.folio.id, kind: "ADVANCE", pay: { method: "UPI", amount: "100", viaGateway: true } })).rejects.toThrow();
    const rep = await oversight.outageReport(outage.id);
    expect(rep.ongoing).toBe(true);
    expect(rep.bookingsMade.map((b) => b.id)).toContain(bk.booking.id);
    expect(rep.bookingChanges.some((c) => c.entityId === bk.booking.id && c.action === "booking.change_dates")).toBe(true);
    expect(rep.rateChanges.length).toBeGreaterThan(0);
    expect(rep.pendingOta.some((p) => p.channel.includes("Outage Site") && p.count > 0)).toBe(true);
    expect(rep.pendingWhatsApp).toBeGreaterThan(0);
    expect(rep.checklist.length).toBeGreaterThan(3);
    await expect(oversight.markOutageReviewed(u.owner, outage.id, "x")).rejects.toThrow(/still down/);
    // recovery
    setProbe(async () => true);
    await checkInternet({ force: true });
    expect((await prisma.outage.findUniqueOrThrow({ where: { id: outage.id } })).endedAt).not.toBeNull();
    await prisma.outbox.updateMany({ where: { status: "PENDING" }, data: { nextAttemptAt: new Date(0) } });
    const sent = await processOutbox({ limit: 500 });
    expect(sent.sent).toBeGreaterThan(0);
    expect(await prisma.outbox.count({ where: { kind: "OTA_PUSH", target: ch.code, status: "PENDING" } })).toBe(0);
    await oversight.markOutageReviewed(u.owner, outage.id, "Checked all sites");
    expect((await prisma.outage.findUniqueOrThrow({ where: { id: outage.id } })).reviewedAt).not.toBeNull();
  });
});

describe("daily report", () => {
  it("computes occupancy, ARR and RevPAR from rooms in use", async () => {
    const before = await oversight.dailyReport(todayStr());
    await checkedInRoom("R1");
    const after = await oversight.dailyReport(todayStr());
    expect(after.roomsSold).toBe(before.roomsSold + 1);
    expect(after.roomRevenue.minus(before.roomRevenue).toString()).toBe("2000");
    expect(after.arr.times(after.roomsSold).toFixed(2)).toBe(after.roomRevenue.toFixed(2));
    expect(after.revPar.times(after.totalRooms).toFixed(2)).toBe(after.roomRevenue.toFixed(2));
  });
});
