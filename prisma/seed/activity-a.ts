// Part A of the sample activity: rules, staff records, stock, front desk, restaurant, bar, housekeeping, maintenance.
import { prisma } from "../../src/core/db";
import { setSetting } from "../../src/core/settings";
import { setNow, d } from "../../src/core/dates";
import { processOutbox } from "../../src/core/outbox";
import * as M from "../../src/modules";
import { TODAY, day, rnd, pick, as, step, approve, file, NAMES, phone } from "./activity-lib";

const { fo, ota, stock, hk, maint, rest, bar, crm } = M;
export const shared: { stays: { id: string; folioId: string; guestId: string }[]; inHouse: string[] } = { stays: [], inHouse: [] };

export async function partA() {
  const owner = await as("owner");

  await step("hotel rules (sample values)", async () => {
    const S = (k: string, v: unknown) => setSetting(owner, k, v);
    await S("frontoffice.checkin_time", "12:00"); await S("frontoffice.checkout_time", "11:00");
    await S("tax.rates", [{ name: "Room tax (sample)", ratePct: 12, appliesTo: "room" }, { name: "Food tax (sample)", ratePct: 5, appliesTo: "food" }, { name: "Bar tax (sample)", ratePct: 18, appliesTo: "bar" }, { name: "Rent tax (sample)", ratePct: 18, appliesTo: "rent" }]);
    await S("bill.header_text", "Hotel Mahi's Gateway, Coimbatore (sample bill)"); await S("bill.footer_text", "Thank you for staying with us");
    await S("rewards.rules", { earn: [{ source: "ROOM", pointsPer100: 5 }, { source: "RESTAURANT", pointsPer100: 2 }, { source: "BAR", pointsPer100: 1 }] });
    await S("offers.rules", { minDaysBetweenOffers: 14 });
    await S("tasks.remind_after_minutes", 30); await S("tasks.escalate_after_minutes", 120); await S("docs.remind_days", 45);
    await S("purchase.match_tolerance", 5); await S("accounts.expense_approval_from", 20000); await S("accounts.petty_cash_limit", 10000);
    await S("attendance.full_day_minutes", 480); await S("attendance.half_day_minutes", 240); await S("leave.max_per_department_per_day", 2);
    await S("maintenance.escalate_hours", 24); await S("maintenance.recurring_count", 3); await S("maintenance.recurring_days", 30); await S("maintenance.amc_remind_days", 45); await S("maintenance.spend_limit", 5000);
    await S("rentals.end_reminder_days", 60); await S("rentals.overdue_grace_days", 3); await S("checks.discount_alert_pct", 20); await S("ota.stale_minutes", 60);
    await S("loans.remind_days", 7); await S("accounts.receivable_remind_days", 15);
  });

  const deptOf: Record<string, string> = { admin: "ACC", frontdesk: "FO", accountant: "ACC", hr: "ACC", store: "STORE", manager: "FO", bar: "BAR", supervisor: "FO", hk: "HK", hksup: "HK", waiter: "REST", kitchen: "REST", tech: "MNT", maint: "MNT" };
  const titleOf: Record<string, string> = { admin: "Administrator", frontdesk: "Receptionist", accountant: "Accountant", hr: "HR executive", store: "Store keeper", manager: "General manager", bar: "Bartender", supervisor: "Front office supervisor", hk: "Room attendant", hksup: "Housekeeping supervisor", waiter: "Waiter", kitchen: "Cook", tech: "Technician", maint: "Maintenance in-charge" };
  const salary: Record<string, string> = { admin: "30000", frontdesk: "18000", accountant: "32000", hr: "28000", store: "20000", manager: "45000", bar: "22000", supervisor: "26000", hk: "14000", hksup: "21000", waiter: "15000", kitchen: "19000", tech: "17000", maint: "29000" };
  await step("staff records for every login, plus staff without logins", async () => {
    const depts = Object.fromEntries((await prisma.department.findMany()).map((x) => [x.code, x.id]));
    let n = 100;
    for (const u of await prisma.user.findMany({ orderBy: { username: "asc" } })) {
      if (!deptOf[u.username]) continue; n++;
      const code = "S" + n; const data = { name: u.name.replace(" Demo", ""), departmentId: depts[deptOf[u.username]], designation: titleOf[u.username], monthlySalary: salary[u.username], joinDate: d(day(-400 + n)), phone: phone(n), userId: u.id, biometricId: String(n) };
      await prisma.employee.upsert({ where: { code }, create: { code, ...data }, update: data });
    }
    const extra: [string, string, string, string][] = [["Murugan", "HK", "Room attendant", "13000"], ["Selvi", "HK", "Room attendant", "13000"], ["Rajesh", "REST", "Cook", "20000"], ["Anbu", "REST", "Waiter", "14500"], ["Kumar", "FO", "Bell boy", "12000"], ["Saravanan", "BAR", "Bar helper", "15000"], ["Gopal", "STORE", "Store assistant", "14000"], ["Velu", "MNT", "Electrician", "18000"]];
    for (const [name, dep, des, sal] of extra) { n++; const code = "S" + n; await prisma.employee.upsert({ where: { code }, create: { code, name, departmentId: depts[dep], designation: des, monthlySalary: sal, joinDate: d(day(-300 + n)), phone: phone(n), biometricId: String(n) }, update: {} }); }
    for (const e of await prisma.employee.findMany({ where: { biometricId: null } })) await prisma.employee.update({ where: { id: e.id }, data: { biometricId: String(900 + Math.floor(rnd() * 90)), monthlySalary: e.monthlySalary ?? "15000" } });
  });

  await step("opening stock", async () => {
    for (const it of await prisma.item.findMany({ where: { active: true } })) {
      const re = Number(it.reorderLevel ?? 0); const base = Math.max(10, Math.round(re * 2.5));
      await stock.receiveStock(owner, it.id, "WAREHOUSE", String(base), "OPENING", "Opening stock (sample)");
      if (it.isLiquor || /beer|soda|whisky/i.test(it.name)) await stock.receiveStock(owner, it.id, "BAR", String(Math.max(6, Math.round(re))), "OPENING", "Bar opening (sample)").catch(() => {});
      if (/towel|soap|sheet|pillow/i.test(it.name)) await stock.receiveStock(owner, it.id, "HOUSEKEEPING", String(Math.max(10, Math.round(re))), "OPENING", "Housekeeping opening (sample)").catch(() => {});
    }
  });

  const desk = await as("frontdesk"), sup = await as("supervisor"), waiter = await as("waiter"), barUser = await as("bar");
  await step("cash shifts", async () => {
    await prisma.cashShift.updateMany({ where: { status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date() } });
    await fo.openShift(desk, "FRONT_DESK", "5000"); await fo.openShift(waiter, "REST", "2000"); await fo.openShift(barUser, "BAR", "3000");
  });

  const rooms = await prisma.room.findMany({ orderBy: { number: "asc" } });
  const channels = await prisma.channel.findMany(); const corp = await prisma.corporateAccount.findFirst();
  let g = 0, rr = 0;
  const nextRoom = () => rooms[(rr++ * 5) % rooms.length];
  const payFor = async (folioId: string) => {
    const s = await fo.folioSummary(prisma, folioId); if (s.balance.lte(0)) return [];
    const m = pick(["CASH", "UPI", "CARD", "UPI"] as const);
    return [{ method: m, amount: s.balance.toFixed(2), reference: m === "CASH" ? undefined : `${m}${100000 + Math.floor(rnd() * 899999)}` }];
  };

  await step("past stays (checked out)", async () => {
    for (let i = 0; i < 34; i++) {
      const nights = 1 + Math.floor(rnd() * 3), start = -(46 - i), room = nextRoom();
      const ci = day(start), co = day(start + nights); if (co >= TODAY) continue;
      const src = pick(["WALK_IN", "DIRECT", "OTA", "CORPORATE", "WALK_IN"] as const);
      try {
        setNow(new Date(ci + "T08:00:00+05:30"));
        const ch = src === "OTA" ? pick(channels) : undefined;
        const b = await fo.createBooking(desk, { guest: { name: NAMES[g % NAMES.length], phone: phone(g) }, source: src, checkIn: ci, checkOut: co, roomIds: [room.id], channelId: ch?.id, externalRef: ch ? `${ch.code.slice(0, 3)}${700000 + i}` : undefined, corporateId: src === "CORPORATE" ? corp?.id : undefined });
        await fo.checkIn(desk, b.booking.id, { idType: "Aadhaar", idNumber: String(2000 + g) });
        if (rnd() > 0.5) await fo.postCharge(desk, b.folio.id, { kind: "EXTRA", description: pick(["Laundry", "Extra bed", "Airport pickup", "Mini bar"]), amount: String(150 + Math.floor(rnd() * 8) * 100), taxKind: "room" });
        setNow(new Date(co + "T10:00:00+05:30"));
        if (src === "CORPORATE") await fo.checkOut(desk, b.booking.id, []); else { const p0 = await payFor(b.folio.id); const extra = (m: string) => [...p0, { method: "CASH" as const, amount: m }]; try { await fo.checkOut(desk, b.booking.id, p0); } catch (e: any) { const m = /Balance of ₹([\d.]+)/.exec(String(e.message)); if (!m) throw e; await fo.checkOut(desk, b.booking.id, extra(m[1])); } }
        shared.stays.push({ id: b.booking.id, folioId: b.folio.id, guestId: b.booking.guestId });
      } catch (e: any) { if (!/taken|past|not free/.test(String(e.message))) throw e; } finally { setNow(null); }
      g++;
    }
  });

  await step("guests in the hotel now, arrivals, future and cancelled bookings", async () => {
    const mk = async (i: number, ci: string, co: string, src: "WALK_IN" | "DIRECT" | "OTA" | "CORPORATE", opts: { checkIn?: boolean; pay?: string; cancel?: string } = {}) => {
      const back = ci < TODAY; if (back) setNow(new Date(ci + "T09:00:00+05:30"));
      const ch = src === "OTA" ? pick(channels) : undefined;
      let b;
      try {
        b = await fo.createBooking(desk, { guest: { name: NAMES[(g + i) % NAMES.length] + (g + i >= NAMES.length ? " Jr" : ""), phone: phone(g + i) }, source: src, checkIn: ci, checkOut: co, roomIds: [nextRoom().id], channelId: ch?.id, externalRef: ch ? `${ch.code.slice(0, 3)}${810000 + i}` : undefined, corporateId: src === "CORPORATE" ? corp?.id : undefined, adults: 1 + Math.floor(rnd() * 2) });
      } finally { setNow(null); }
      if (opts.checkIn) { await fo.checkIn(desk, b.booking.id, { idType: "Aadhaar", idNumber: String(5000 + i) }); shared.inHouse.push(b.booking.id); }
      if (opts.pay) await fo.takeAdvance(desk, b.folio.id, { method: "UPI", amount: opts.pay, reference: "ADV" + (300000 + i) });
      if (opts.cancel) await fo.cancelBooking(desk, b.booking.id, opts.cancel);
      shared.stays.push({ id: b.booking.id, folioId: b.folio.id, guestId: b.booking.guestId });
    };
    await mk(0, day(-3), day(1), "DIRECT", { checkIn: true, pay: "2000" });
    await mk(1, day(-2), day(2), "OTA", { checkIn: true });
    await mk(2, day(-1), day(1), "WALK_IN", { checkIn: true, pay: "1000" });
    await mk(3, day(-1), day(3), "CORPORATE", { checkIn: true });
    await mk(4, day(0), day(1), "WALK_IN", { checkIn: true });
    await mk(5, day(0), day(2), "DIRECT", { checkIn: true, pay: "1500" });
    await mk(6, day(0), day(2), "OTA"); await mk(7, day(0), day(1), "DIRECT", { pay: "1000" }); await mk(8, day(0), day(3), "CORPORATE");
    await mk(9, day(1), day(3), "OTA"); await mk(10, day(2), day(5), "DIRECT", { pay: "3000" }); await mk(11, day(3), day(4), "WALK_IN"); await mk(12, day(5), day(8), "OTA"); await mk(13, day(7), day(9), "DIRECT"); await mk(14, day(9), day(12), "CORPORATE"); await mk(15, day(12), day(14), "OTA");
    await mk(16, day(1), day(2), "DIRECT", { cancel: "Guest changed plans" }); await mk(17, day(4), day(6), "OTA", { cancel: "Cancelled on the travel website" });
  });

  await step("travel website prices", async () => {
    for (const ch of channels) for (const t of await prisma.roomType.findMany()) await ota.setChannelInventory(sup, { channelId: ch.id, roomTypeId: t.id, from: day(0), to: day(30), rate: String(Math.round(Number(t.baseRate) * 1.05)), maxOffer: 8 }).catch(() => {});
    await ota.queueFullSync(sup); await processOutbox();
  });

  await step("restaurant orders and bills", async () => {
    const tables = await prisma.diningTable.findMany({ where: { outlet: "REST" }, orderBy: { name: "asc" } }); const menu = await prisma.menuItem.findMany({ where: { outlet: "REST" } });
    const bills: string[] = [];
    for (let i = 0; i < 9; i++) {
      const lines = [...new Set([pick(menu).id, pick(menu).id, pick(menu).id])].map((id) => ({ menuItemId: id, qty: 1 + Math.floor(rnd() * 3) }));
      const o = await rest.placeOrder(waiter, { outlet: "REST", tableId: i < tables.length ? tables[i].id : null, source: "STAFF", lines });
      await rest.confirmOrder(waiter, o.id, {}); await rest.setOrderStatus(waiter, o.id, "PREPARING"); await rest.setOrderStatus(waiter, o.id, "READY"); await rest.setOrderStatus(waiter, o.id, "SERVED");
      bills.push(o.billId!);
    }
    for (const [i, id] of bills.entries()) {
      if (i >= 6) continue; // the last ones stay open
      if (i < 4) await crm.attachGuestToBill(waiter, id, { name: NAMES[i], phone: phone(i) }).catch(() => {});
      const s = await rest.billSummary(prisma, id); const m = pick(["CASH", "UPI", "CARD"] as const);
      await rest.settleBill(waiter, id, [{ method: m, amount: s.due.toFixed(2), reference: m === "CASH" ? undefined : `${m}${200000 + i}` }]);
    }
  });
  await step("restaurant bill posted to a room", async () => {
    const menu = await prisma.menuItem.findMany({ where: { outlet: "REST" } });
    const room = await prisma.bookingRoom.findFirst({ where: { booking: { status: "CHECKED_IN" }, active: true } });
    if (room) { const o = await rest.placeOrder(waiter, { outlet: "REST", roomId: room.roomId, source: "STAFF", lines: [{ menuItemId: menu[0].id, qty: 2 }] }); await rest.confirmOrder(waiter, o.id, {}); for (const st of ["PREPARING", "READY", "SERVED"] as const) await rest.setOrderStatus(waiter, o.id, st); }
  });

  await step("bar day and sales", async () => {
    const tracked = await bar.trackedItems();
    await bar.openBarDay(barUser, tracked.map((t: any) => ({ itemId: t.id ?? t.item?.id, sealedUnits: "12", openWeightsG: [] })));
    const menu = await prisma.menuItem.findMany({ where: { outlet: "BAR" } });
    for (let i = 0; i < 6; i++) {
      const o = await rest.placeOrder(barUser, { outlet: "BAR", source: "STAFF", lines: [{ menuItemId: pick(menu).id, qty: 1 + Math.floor(rnd() * 3) }] });
      await rest.confirmOrder(barUser, o.id, { ageVerified: true });
      if (i < 5) { const s = await rest.billSummary(prisma, o.billId!); const m = pick(["CASH", "UPI", "CARD"] as const); await rest.settleBill(barUser, o.billId!, [{ method: m, amount: s.due.toFixed(2), reference: m === "CASH" ? undefined : `${m}${400000 + i}` }]); }
    }
  });

  await step("housekeeping tasks and linen", async () => {
    const hkSup = await as("hksup"), hkU = await as("hk");
    await hk.generateDailyTasks(hkSup, TODAY);
    const ts = await prisma.hkTask.findMany({ where: { date: d(TODAY) }, take: 14, orderBy: { createdAt: "asc" } });
    for (const [i, t] of ts.entries()) {
      await hk.assignTask(hkSup, t.id, hkU.id);
      if (i < 7) {
        await hk.startTask(hkU, t.id); const items = ((t as any).checklist as any[]) ?? [];
        for (let k = 0; k < items.length; k++) await hk.tickChecklist(hkU, t.id, k, true).catch(() => {});
        await hk.completeTask(hkU, t.id).catch(() => {}); if (i < 4) await hk.inspectTask(hkSup, t.id, true).catch(() => {});
      }
    }
    for (const l of await prisma.linenItem.findMany()) { await hk.moveLinen(hkSup, l.id, "SENT", 40, "To laundry (sample)"); await hk.moveLinen(hkSup, l.id, "RETURNED", 34, "Back from laundry (sample)"); await hk.moveLinen(hkSup, l.id, "DAMAGED", 2, "Torn (sample)"); }
  });

  await step("maintenance tickets, schedules and contracts", async () => {
    const eqs = await prisma.equipment.findMany(); const maintU = await as("maint"), tech = await as("tech");
    const mk = async (by: string, title: string, o: any, plan: "new" | "assigned" | "working" | "fixed" | "closed", cost?: string) => {
      const u = await as(by); const t = await maint.createTicket(u, { title, ...o });
      if (plan === "new") return; await maint.assignTicket(maintU, t.id, tech.id); if (plan === "assigned") return;
      await maint.startWork(tech, t.id); if (plan === "working") return;
      await maint.recordWork(tech, t.id, { workDone: "Checked and repaired (sample)", partsUsed: cost ? "Spare part" : undefined, cost }); if (plan === "fixed") return;
      await maint.confirmFix(u, t.id, { accept: true });
    };
    await mk("frontdesk", "AC not cooling", { roomId: rooms[3].id, priority: "HIGH", equipmentId: eqs[0]?.id }, "assigned");
    await mk("hk", "Tap leaking in bathroom", { roomId: rooms[7].id, priority: "MEDIUM" }, "working");
    await mk("waiter", "Rooftop light flickering", { location: "Rooftop restaurant", priority: "MEDIUM" }, "new");
    await mk("hksup", "Lift door sensor fault", { location: "Main stairs", priority: "URGENT", equipmentId: eqs[2]?.id }, "assigned");
    await mk("bar", "Bar fridge not holding temperature", { location: "Bar", priority: "HIGH" }, "fixed", "1800");
    await mk("frontdesk", "Generator service", { location: "Basement", priority: "LOW", equipmentId: eqs[1]?.id }, "closed", "3200");
    await mk("hk", "AC filter cleaning", { roomId: rooms[10].id, priority: "LOW", equipmentId: eqs[0]?.id }, "closed", "400");
    await mk("frontdesk", "AC remote broken", { roomId: rooms[12].id, priority: "LOW", equipmentId: eqs[0]?.id }, "closed", "250");
    if (eqs[0]) await maint.addSchedule(maintU, { equipmentId: eqs[0].id, title: "Clean AC filters", everyDays: 30, firstDue: day(5), leadDays: 3 });
    if (eqs[1]) await maint.addSchedule(maintU, { equipmentId: eqs[1].id, title: "Generator oil and load test", everyDays: 90, firstDue: day(20), leadDays: 7 });
    if (eqs[2]) await maint.saveAmc(maintU, { equipmentId: eqs[2].id, vendorName: "Sample Lift Services", startDate: day(-300), endDate: day(40), cost: "48000" });
    await maint.saveEquipment(maintU, { code: "AC-REST", name: "Rooftop AC (sample)", location: "Rooftop", purchaseDate: day(-500), cost: "65000", warrantyUntil: day(200), supplier: "Sample Cooling Co" });
  });
  void approve; void file;
}
