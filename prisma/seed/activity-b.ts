// Part B of the sample activity: purchase, accounts, rentals, staff, guests, tasks, messages, documents, approvals.
import { prisma } from "../../src/core/db";
import type { SessionUser } from "../../src/core/auth";
import { d, iso } from "../../src/core/dates";
import { processOutbox } from "../../src/core/outbox";
import * as M from "../../src/modules";
import { TODAY, day, rnd, pick, as, step, approve, file, sys, phone, NAMES } from "./activity-lib";
import { shared } from "./activity-a";

const { fo, rest, oversight, purchase: pu, accounts: ac, rentals: rn, staff: st, crm, tasks: tk, messaging: ms, documents: dc } = M;

export async function partB() {
  const owner = await as("owner"), desk = await as("frontdesk"), sup = await as("supervisor"), waiter = await as("waiter");
  const rooms = await prisma.room.findMany({ orderBy: { number: "asc" } }); const corp = await prisma.corporateAccount.findFirst(); const channels = await prisma.channel.findMany();

  await step("purchase requests, orders, goods and invoices", async () => {
    const storeU = await as("store"), buyer = await as("accountant");
    const vendors = await prisma.vendor.findMany({ orderBy: { code: "asc" } }); const items = await prisma.item.findMany({ where: { active: true }, take: 8, orderBy: { code: "asc" } });
    const flow = async (reason: string, picks: typeof items, upTo: "request" | "order" | "received" | "invoiced" | "mismatch" | "paying") => {
      const mr = await pu.raiseRequest(storeU, { reason, departmentId: null, lines: picks.map((it, i) => ({ itemId: it.id, qty: String(20 + i * 10) })) });
      if (upTo === "request") return; await approve(mr.id);
      const quotes: any[] = [];
      for (const [k, v] of vendors.slice(0, 3).entries()) quotes.push(await pu.recordQuotation(buyer, mr.id, v.id, picks.map((it) => ({ itemId: it.id, unitPrice: String(Math.max(5, Math.round(Number(it.cost) * (1 + k * 0.06)))) })), { reference: "QT-" + (100 + k) }));
      const po = await pu.createPurchaseOrder(buyer, { quotationId: quotes[0].id, expectedAt: day(3) }); await approve(po.id);
      if (upTo === "order") return;
      const pol = await prisma.purchaseOrderLine.findMany({ where: { poId: po.id } });
      await pu.receiveGoods(storeU, po.id, pol.map((l) => ({ poLineId: l.id, accepted: l.qty.toString(), rejected: "0" })), "Received in good order (sample)"); if (upTo === "received") return;
      const net = pol.reduce((a, l) => a + Number(l.qty) * Number(l.unitPrice), 0); const taxAmt = Math.round(net * 0.05); const total = String(net + taxAmt);
      const inv = await pu.enterInvoice(buyer, { vendorId: po.vendorId, invoiceNo: "INV-" + Math.floor(1000 + rnd() * 8999), invoiceDate: day(-1), poId: po.id, amount: upTo === "mismatch" ? String(Number(total) + 900) : total, taxAmount: String(taxAmt), attachmentId: await file() });
      if (upTo === "paying") await pu.requestVendorPayment(buyer, inv.id, { amount: total, method: "BANK", reference: "NEFT" + Math.floor(rnd() * 1e6) });
    };
    await flow("Monthly kitchen and bar stock (sample)", items.slice(0, 4), "paying");
    await flow("Housekeeping supplies (sample)", items.slice(2, 6), "invoiced");
    await flow("Bar restock (sample)", items.slice(4, 8), "mismatch");
    await flow("Guest amenities (sample)", items.slice(0, 3), "received");
    await flow("Rooftop kitchen order (sample)", items.slice(1, 4), "order");
    await flow("Cleaning chemicals (sample)", items.slice(3, 5), "request");
    await flow("Linen top-up (sample)", items.slice(5, 7), "request");
  });

  await step("expenses, bank, loan, budget, receipts", async () => {
    const acct = await as("accountant"); const accId = async (k: string) => (await prisma.account.findUniqueOrThrow({ where: { sysKey: k } })).id;
    const depts = Object.fromEntries((await prisma.department.findMany()).map((x) => [x.code, x.id]));
    const pc = await ac.requestPettyCash(acct, "20000", "Opening petty cash float (sample)"); await approve(pc.id);
    const ex: [number, string, string, string, string, string, "PETTY" | "BANK" | "CASH", string][] = [
      [-1, "EXP_GENERAL", "Sample Stationers", "450", "0", "Printer paper and registers", "PETTY", "FO"], [-2, "EXP_MAINT", "City Electricals", "3200", "576", "Wiring repair on 2nd floor", "BANK", "MNT"], [-3, "EXP_GENERAL", "Sample Courier", "380", "0", "Courier charges", "PETTY", "ACC"],
      [-5, "EXP_GENERAL", "Sri Gas Agency", "5600", "280", "Kitchen gas cylinders", "CASH", "REST"], [-6, "EXP_MAINT", "Cool Air Services", "1850", "333", "AC gas refill", "BANK", "MNT"], [-8, "EXP_GENERAL", "Municipal Corporation", "2400", "0", "Trade licence fee", "BANK", "ACC"],
      [-10, "EXP_GENERAL", "Fresh Flowers", "1200", "0", "Lobby flowers for the week", "PETTY", "FO"], [-12, "EXP_GENERAL", "Sample Printers", "4800", "864", "Menu cards and QR stands", "BANK", "REST"], [-15, "EXP_GENERAL", "Sample Cable TV", "1500", "270", "Monthly cable bill", "BANK", "FO"], [-20, "EXP_GENERAL", "Electricity Board", "38500", "0", "Monthly electricity (high value, waits for approval)", "BANK", "ACC"],
    ];
    for (const [off, key, payee, amt, tax, narr, from, dp] of ex) await ac.recordExpense(acct, { date: day(off), accountId: await accId(key), departmentId: depts[dp], payee, amount: amt, taxAmount: tax, paidFrom: from, narration: narr, attachmentId: await file() });
    await ac.importBankStatement(acct, await accId("BANK"), ["date,description,amount,reference", `${day(-4)},NEFT credit Sample Corp,25000,NEFT500001`, `${day(-3)},UPI settlement,18250,UPI500002`, `${day(-2)},Bank charges,-236,CHG500003`, `${day(-2)},Cheque to vendor,-14500,CHQ500004`, `${day(-1)},Card settlement,32400,CRD500005`].join("\n"));
    await ac.createLoan(owner, { name: "Renovation loan (sample)", lender: "Sample Bank", principal: "1500000", annualRatePct: "9.5", months: 60, startDate: day(-95), receivedInto: "BANK" });
    for (const dp of ["FO", "HK", "REST", "BAR", "MNT", "STORE"]) await ac.setBudget(acct, depts[dp], TODAY.slice(0, 7), dp === "MNT" ? "8000" : "25000");
    await ac.syncPostings();
  });
  await step("company payment and petty cash top-up", async () => {
    const acct = await as("accountant");
    if (corp) await ac.recordCorporateReceipt(acct, corp.id, { amount: "1000", method: "BANK", reference: "NEFT800001", receivedOn: day(-1) });
    await ac.requestPettyCash(await as("frontdesk"), "5000", "Top up petty cash box (sample)");
    await ac.syncPostings();
  });
  await step("travel website payout", async () => {
    const acct = await as("accountant"); const ch = channels[0];
    const b = await prisma.booking.findFirst({ where: { channelId: ch.id, status: "CHECKED_OUT", externalRef: { not: null } } });
    if (b) await ac.recordOtaPayout(acct, { channelId: ch.id, reference: "PAYOUT-" + Math.floor(rnd() * 99999), receivedOn: day(-1), bookings: [{ ref: b.externalRef!, amount: "2000" }], commission: "300" });
  });

  await step("rentals", async () => {
    const acct = await as("accountant");
    const defs: [string, string, string, string, string, string][] = [["Sample Tenant (shop)", "Ground floor shop 1", "35000", "105000", "2026-04-01", "2027-03-31"], ["Sample Jewellers", "Ground floor shop 2", "42000", "126000", "2026-06-01", "2027-05-31"], ["Sample Cafe Pvt Ltd", "First floor hall", "60000", "180000", "2026-02-01", "2027-01-31"]];
    for (const [i, [name, unit, rent, dep, s, e]] of defs.entries()) {
      const t = (await prisma.tenant.findFirst({ where: { name } })) ?? (await rn.saveTenant(acct, { name, phone: phone(70 + i), email: `tenant${i}@example.com`, taxId: "33AAAAA0000A1Z" + i }));
      if (await prisma.rentalAgreement.findFirst({ where: { unit } })) continue;
      const a = await rn.createAgreement(acct, { tenantId: t.id, unit, startDate: s, endDate: e, monthlyRent: rent, deposit: dep, dueDay: 5, escalations: i === 0 ? [{ effectiveDate: "2027-01-01", newRent: "38500" }] : [], attachmentId: await file() });
      await rn.receiveDeposit(acct, a.id, "BANK", s);
      for (const m of ["2026-10", "2026-11", "2026-12"]) await rn.generateDues(acct, m);
      for (const due of await prisma.rentDue.findMany({ where: { agreementId: a.id }, orderBy: { month: "asc" } })) {
        const full = (Number(due.rent) + Number(due.taxAmount)).toFixed(2);
        if (due.month < "2026-12" || i === 1) await rn.recordRentPayment(acct, due.id, { amount: full, method: "BANK", reference: "RENT" + Math.floor(rnd() * 1e6), paidOn: iso(due.dueDate) });
        else if (i === 0) await rn.recordRentPayment(acct, due.id, { amount: "15000", method: "UPI", reference: "UPI" + Math.floor(rnd() * 1e6), paidOn: day(-8) });
      }
    }
    await rn.runRentalJobs(owner);
  });

  await step("attendance device, roster, punches and attendance", async () => {
    const hrU = await as("hr");
    const dev = await st.registerDevice(hrU, "GATE1", "Main gate machine (sample)");
    const shifts = await prisma.shift.findMany({ where: { code: { in: ["M", "E"] } } }); const M1 = shifts.find((s) => s.code === "M")!, E1 = shifts.find((s) => s.code === "E")!;
    const emps = await prisma.employee.findMany({ where: { status: "ACTIVE", biometricId: { not: null } }, orderBy: { code: "asc" } });
    const punches: { userId: string; at: string }[] = [];
    for (const [ei, e] of emps.entries()) for (let o = -54; o <= 14; o++) {
      const dt = day(o); const off = (d(dt).getUTCDay() + ei) % 7 === 0; const sh = ei % 4 === 3 ? E1 : M1;
      await st.setRoster(hrU, e.id, dt, off ? null : sh.id);
      if (off || o > 0) continue;
      const roll = rnd(); if (roll < 0.03) continue;
      const hh = Number(sh.startTime.split(":")[0]); const late = roll > 0.9 ? 25 + Math.floor(rnd() * 30) : Math.floor(rnd() * 8) - 4;
      const inAt = new Date(`${dt}T${String(hh).padStart(2, "0")}:00:00+05:30`).getTime() + late * 60000;
      punches.push({ userId: e.biometricId!, at: new Date(inAt).toISOString() });
      if (!(o === 0 || roll > 0.985)) punches.push({ userId: e.biometricId!, at: new Date(inAt + (8 * 60 + Math.floor(rnd() * 20)) * 60000).toISOString() });
    }
    for (let i = 0; i < punches.length; i += 500) await st.ingestPunches(dev.device.code, dev.key, punches.slice(i, i + 500));
    for (let o = -54; o <= 0; o++) await st.computeAttendance(day(o));
  });
  await step("leave and salary advances", async () => {
    const types = await prisma.leaveType.findMany(); const cl = types.find((t) => t.code === "CL")!, sl = types.find((t) => t.code === "SL")!;
    const emp = async (u: string) => prisma.employee.findFirstOrThrow({ where: { userId: (await as(u)).id } });
    await st.requestLeave(await as("hk"), (await emp("hk")).id, { typeId: cl.id, fromDate: day(6), toDate: day(7), reason: "Family function" });
    await st.requestLeave(await as("waiter"), (await emp("waiter")).id, { typeId: sl.id, fromDate: day(3), toDate: day(3), reason: "Not well" });
    const l3 = await st.requestLeave(await as("bar"), (await emp("bar")).id, { typeId: cl.id, fromDate: day(-12), toDate: day(-11), reason: "Travel" }); await approve((l3 as any).id);
    await st.requestAdvance(await as("kitchen"), (await emp("kitchen")).id, { amount: "6000", instalments: 3, reason: "Medical expense" });
    const adv = await st.requestAdvance(await as("tech"), (await emp("tech")).id, { amount: "4000", instalments: 2, reason: "School fees" }); await approve((adv as any).id);
  });
  await step("payroll for last month", async () => {
    const hrU = await as("hr"), acct = await as("accountant"); const month = TODAY.slice(0, 5) + String(Number(TODAY.slice(5, 7)) - 1).padStart(2, "0");
    for (const m of await prisma.attendanceDay.findMany({ where: { status: "MISSING_PUNCH", date: { lt: d(TODAY) } } })) { if (!m.firstIn) continue; const c = await st.requestCorrection(hrU, { employeeId: m.employeeId, date: iso(m.date), newOut: new Date(m.firstIn.getTime() + 8.2 * 3600000).toISOString(), reason: "Forgot to punch out (sample)" }); await approve(c.id); await st.computeAttendance(iso(m.date)); }
    const run = await st.preparePayroll(hrU, month); await st.checkPayroll(acct, run.id); await st.submitPayroll(hrU, run.id); await approve(run.id); await st.payPayroll(acct, run.id, "BANK");
  });

  await step("guest consent, rewards and offers", async () => {
    const guests = await prisma.guest.findMany({ where: { phone: { not: null } }, orderBy: { createdAt: "asc" } });
    for (const [i, gu] of guests.entries()) if (i % 5 !== 4) await crm.setConsent(sup, gu.id, true);
    await crm.setConsent(sup, guests[1].id, false);
    await crm.syncRewards();
    const o1 = await crm.createOffer(owner, { title: "Welcome back: 10% off a weekend stay (sample)", message: "Thank you for staying with us. Enjoy 10% off your next weekend stay.", benefit: "10% off room rate", validFrom: day(-5), validTo: day(40), code: "WELCOME10", audience: { minVisits: 1, source: "HOTEL" } });
    await crm.sendOffer(owner, o1.id);
    await crm.createOffer(owner, { title: "Dinner for two on the rooftop (sample)", message: "Join us for dinner under the stars.", benefit: "Free dessert with two main courses", validFrom: day(0), validTo: day(30), code: "ROOFTOP", audience: { source: "ANY" } });
    const sent = await prisma.offerSend.findFirst({ where: { offerId: o1.id } });
    if (sent) { const bk = await prisma.booking.findFirst({ where: { guestId: sent.guestId, status: { in: ["CHECKED_IN", "BOOKED"] } } }); if (bk) await crm.redeemOffer(desk, "WELCOME10", { bookingId: bk.id }); }
    await crm.requestRewardAdjustment(sup, guests[2].id, 200, "Compensation for a delayed check-in (sample)");
    await processOutbox();
  });

  await step("daily tasks, handovers and scores", async () => {
    const depts = Object.fromEntries((await prisma.department.findMany()).map((x) => [x.code, x.id]));
    const dow = d(TODAY).getUTCDay(), dom = Math.min(28, d(TODAY).getUTCDate());
    const T: [string, string, string, string, string[], boolean, number | null, number | null][] = [
      ["HK", "Public areas walk-round (sample)", "DAILY", "11:00", ["Lobby clean", "Corridors clean", "Rooftop clean"], true, null, null], ["HK", "Linen stock count (sample)", "WEEKLY", "16:00", ["Count clean linen", "Count dirty linen", "Note shortages"], false, dow, null],
      ["FO", "Check key cabinet and register (sample)", "DAILY", "09:00", ["Keys counted", "Register signed"], false, null, null], ["FO", "Verify tomorrow's arrivals (sample)", "DAILY", "17:00", ["Call guests", "Assign rooms", "Prepare keys"], false, null, null],
      ["REST", "Opening checklist (sample)", "DAILY", "10:00", ["Tables set", "Menu cards ready", "Cold storage temperature noted"], true, null, null], ["REST", "Deep clean kitchen (sample)", "MONTHLY", "15:00", ["Chimney", "Floor drains", "Fridges"], true, null, dom],
      ["BAR", "Bar opening checks (sample)", "DAILY", "11:00", ["Stock sealed", "Glasses clean", "Licence displayed"], false, null, null], ["MNT", "Water tank and pump check (sample)", "DAILY", "08:00", ["Tank level", "Pump sound", "Leaks"], true, null, null],
      ["STORE", "Receive and stack deliveries (sample)", "DAILY", "13:00", ["Check delivery notes", "Stack and label"], false, null, null],
    ];
    for (const [dp, title, frequency, dueTime, items, photoRequired, weekday, monthDay] of T) if (!(await prisma.taskTemplate.findFirst({ where: { title } }))) await tk.saveTemplate(owner, { departmentId: depts[dp], title, frequency, dueTime, items, photoRequired, weekday, monthDay });
    for (let o = -7; o <= 0; o++) await tk.generateTasks(day(o));
    const checker = await prisma.user.findFirstOrThrow({ where: { username: "hksup" } });
    for (const t of await prisma.task.findMany({ where: { date: { lt: d(TODAY) }, status: "OPEN" } })) {
      if (rnd() < 0.08) continue; const lateMin = rnd() < 0.15 ? 20 + Math.floor(rnd() * 90) : -Math.floor(rnd() * 60);
      await prisma.task.update({ where: { id: t.id }, data: { items: (t.items as any[]).map((i) => ({ ...i, done: true })), status: rnd() < 0.7 ? "VERIFIED" : "DONE", completedAt: new Date(t.dueAt.getTime() + lateMin * 60000), completedById: t.assigneeId, verifiedById: checker.id, verifiedAt: new Date(t.dueAt.getTime() + 3600000), photoIds: t.photoRequired ? [await file()] : [] } });
    }
    const todayTasks = await prisma.task.findMany({ where: { date: d(TODAY), status: "OPEN" }, orderBy: { dueAt: "asc" } });
    for (const [i, t] of todayTasks.entries()) {
      if (!t.assigneeId || i % 3 === 2) continue; const who = await prisma.user.findUniqueOrThrow({ where: { id: t.assigneeId } }); const su = await as(who.username);
      for (let k = 0; k < (t.items as any[]).length; k++) await tk.tickItem(su, t.id, k, true);
      if (t.photoRequired) await tk.addTaskPhoto(su, t.id, await file());
      await tk.completeTask(su, t.id, "Done (sample)");
    }
    await tk.writeHandover(await as("hk"), depts.HK, "Rooms 3 and 7 need extra towels. Linen van comes at 4 pm. (sample)");
    await tk.writeHandover(desk, depts.FO, "Guest in room 5 asked for late checkout tomorrow. Two OTA arrivals expected after 10 pm. (sample)");
    await tk.runTaskReminders();
  });

  await step("complaints and incidents", async () => {
    const depts = Object.fromEntries((await prisma.department.findMany()).map((x) => [x.code, x.id]));
    const c: [string, string, string, string, string, string][] = [["supervisor", "COMPLAINT", "Noisy room next to lift (sample)", "Guest in a first floor room says the lift is noisy at night.", "FO", "assign"], ["waiter", "COMPLAINT", "Slow service at rooftop (sample)", "Table 3 waited 40 minutes for starters.", "REST", "open"], ["hk", "DAMAGE", "Broken lamp in room 12 (sample)", "Bedside lamp found broken at checkout.", "HK", "resolve"], ["frontdesk", "GUEST_DISPUTE", "Disputed minibar charge (sample)", "Guest says he did not take two soft drinks.", "FO", "assign"], ["frontdesk", "REQUEST", "Extra pillows for room 9 (sample)", "Guest asked for two extra pillows.", "HK", "resolve"], ["bar", "OTHER", "Glass breakage at bar (sample)", "Six glasses broken during cleaning.", "BAR", "open"]];
    for (const [by, kind, title, description, dp, plan] of c) {
      const cs = await ms.openCase(await as(by), { kind, title, description, departmentId: depts[dp], roomId: rooms[2].id });
      if (plan !== "open") { await ms.assignCase(sup, cs.id, (await as("manager")).id); await ms.addCaseNote(await as("manager"), cs.id, "Looking into it (sample)"); }
      if (plan === "resolve") await ms.resolveCase(await as("manager"), cs.id, "Sorted out with the guest (sample)");
    }
  });

  await step("messages and announcements", async () => {
    await ms.syncDepartmentChannels();
    const talk: [string, string, string[]][] = [["frontdesk", "supervisor", ["Room 5 wants a late checkout tomorrow, can we allow it?", "Yes till 2 pm, no charge. Note it in the handover.", "Done, thanks."]], ["hksup", "hk", ["Please do room 8 first, guest arriving early.", "Okay madam, starting now."]], ["tech", "maint", ["AC in room 4 needs a gas refill, parts will come tomorrow.", "Fine, order it from Cool Air."]], ["store", "accountant", ["Delivery from the provisions vendor is in. Invoice is on the way.", "Thanks, send me a photo of the bill."]]];
    for (const [a, b, msgs] of talk) { const A = await as(a), B = await as(b); const conv = await ms.openDirect(A, B.id); for (const [i, m] of msgs.entries()) await ms.postMessage(i % 2 === 0 ? A : B, conv.id, m); }
    for (const [dp, by, text] of [["HK", "hksup", "Reminder: wear gloves while using the new cleaning chemical."], ["FO", "supervisor", "Large corporate group arrives on Friday, 8 rooms. Please keep rooms ready."], ["REST", "waiter", "Chef's special tonight: Chettinad chicken."]] as const) {
      const dept = await prisma.department.findUniqueOrThrow({ where: { code: dp } }); const ch = await prisma.conversation.findUniqueOrThrow({ where: { departmentId: dept.id } }); await ms.postMessage(await as(by), ch.id, text).catch(() => {});
    }
    const a1 = await ms.announce(owner, { title: "Festival season staffing (sample)", body: "Leave will be limited from 20th to 30th. Please plan your leave early.", departmentId: null });
    const a2 = await ms.announce(await as("hr"), { title: "Fire safety drill on Friday at 4 pm (sample)", body: "All departments to assemble at the main gate. Attendance will be taken.", departmentId: null });
    for (const u of ["frontdesk", "hk", "waiter", "supervisor", "accountant"]) await ms.acknowledge(await as(u), a1.id);
    for (const u of ["hk", "bar", "store"]) await ms.acknowledge(await as(u), a2.id);
  });

  await step("documents", async () => {
    const hrU = await as("hr"), acct = await as("accountant"), maintU = await as("maint");
    const D: [SessionUser, string, string, string, number | null, string[], string][] = [
      [hrU, "LICENCE", "Trade licence", "TL/2026/0412", 20, ["accountant", "department_head"], "hr"], [hrU, "LICENCE", "Fire safety certificate", "FS-88123", 75, ["department_head", "maintenance_incharge"], "maint"], [acct, "LICENCE", "Liquor licence", "LQ-4471", 310, ["accountant"], "accountant"],
      [acct, "INSURANCE", "Building and contents insurance", "POL-22918", 38, ["accountant"], "accountant"], [maintU, "WARRANTY", "Lift warranty", "WR-LIFT-1", 400, ["maintenance_incharge", "department_head"], "maint"], [maintU, "MAINTENANCE", "Generator AMC agreement", "AMC-GEN-7", 120, ["maintenance_incharge", "accountant"], "maint"],
      [hrU, "EMPLOYEE", "Employment contract: Housekeeper", "EMP-HK-12", null, ["hr"], "hr"], [hrU, "POLICY", "Staff leave policy", "POL-HR-1", null, ["employee", "hr", "department_head", "front_desk", "housekeeping_staff", "waiter", "bar_staff"], "hr"],
      [acct, "RENTAL", "Cafe lease agreement", "LEASE-3", 36, ["accountant"], "accountant"], [acct, "VENDOR", "Provisions supply agreement", "VEN-11", 260, ["accountant", "purchase_staff", "store_keeper"], "accountant"],
    ];
    for (const [u, cat, title, ref, expIn, roles, resp] of D) await dc.addDocument(u, { category: cat, title: title + " (sample)", reference: ref, expiresOn: expIn == null ? undefined : day(expIn), allowedRoles: roles, responsibleId: (await as(resp)).id, attachmentId: await file("Document") });
    await dc.runDocumentReminders();
  });

  await step("approvals waiting", async () => {
    const ih = await prisma.booking.findFirst({ where: { status: "CHECKED_IN" }, include: { folio: true } });
    if (ih?.folio) { await fo.requestDiscount(sup, ih.folio.id, "500", "Guest complained about noise (sample)"); await fo.requestDiscount(desk, ih.folio.id, "300", "Regular guest courtesy (sample)"); }
    const o = await prisma.bill.findFirst({ where: { outlet: "REST", status: "OPEN" } }); if (o) await rest.requestBillDiscount(waiter, o.id, "100", "Birthday guest (sample)");
  });
  await step("daily checks and posting", async () => { await oversight.runDailyChecks(sys); await ac.syncPostings(); await ms.syncDepartmentChannels(); await processOutbox(); });
  void shared; void NAMES; void pick; void fo;
}
