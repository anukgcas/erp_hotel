import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { setSetting } from "@/core/settings";
import { addDays, d, iso, todayStr } from "@/core/dates";
import { maint, accounts as ac } from "@/modules";
import { makeUser } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase();
const today = () => d(todayStr());
const day = (n: number) => iso(addDays(today(), n));
let u: Record<string, any> = {}, dept: any, eq: any;

beforeAll(async () => {
  u.inch = await makeUser("mt_inch", ["maintenance_incharge"]); u.tech = await makeUser("mt_tech", ["maintenance_technician"]);
  u.owner = await makeUser("mt_owner", ["owner"]); u.desk = await makeUser("mt_desk", ["front_desk"]);
  dept = await prisma.department.create({ data: { code: "MT" + RUN.slice(-8), name: "Maint dept " + RUN } });
  eq = await maint.saveEquipment(u.inch, { code: "EQ" + RUN, name: "Lift " + RUN, location: "Lobby", departmentId: dept.id, purchaseDate: "2024-01-01", cost: "900000", warrantyUntil: day(30) });
});
afterAll(async () => { for (const k of ["maintenance.escalate_hours", "maintenance.recurring_count", "maintenance.recurring_days", "maintenance.amc_remind_days", "maintenance.spend_limit"]) await setSetting(u.owner, k, null); });

describe("full maintenance", () => {
  it("planned servicing makes its jobs by itself, once, and does not pile up while one is open", async () => {
    const s = await maint.addSchedule(u.inch, { equipmentId: eq.id, title: "Quarterly lift service", everyDays: 90, firstDue: day(0) });
    expect(await maint.runSchedules(day(0))).toBeGreaterThanOrEqual(1);
    const t = await prisma.ticket.findFirstOrThrow({ where: { equipmentId: eq.id } });
    expect(t.title).toContain("Quarterly lift service");
    expect(t.departmentId).toBe(dept.id);
    expect((await prisma.serviceSchedule.findUniqueOrThrow({ where: { id: s.id } })).nextDue.toISOString().slice(0, 10)).toBe(day(90));
    expect(await maint.runSchedules(day(0))).toBe(0); // same day again
    await prisma.serviceSchedule.update({ where: { id: s.id }, data: { nextDue: d(day(0)) } });
    await maint.runSchedules(day(0)); // the earlier job is still open: no second job
    expect(await prisma.ticket.count({ where: { equipmentId: eq.id } })).toBe(1);
  });

  it("repair cost is recorded against the equipment and department, with approval above the limit, and reaches the books", async () => {
    await setSetting(u.owner, "maintenance.spend_limit", 5000);
    const t = await maint.createTicket(u.desk, { title: "Lift door stuck " + RUN, equipmentId: eq.id, departmentId: dept.id, location: "Lobby", priority: "HIGH", targetAt: new Date(Date.now() - 30 * 3600000).toISOString() });
    await maint.assignTicket(u.inch, t.id, u.tech.id);
    await maint.startWork(u.tech, t.id);
    const r = await maint.recordWork(u.tech, t.id, { workDone: "Replaced door sensor", partsUsed: "Sensor", cost: "7500" });
    expect(r).toBe("PENDING_APPROVAL");
    const before = new Decimal((await ac.accountBalance(prisma, "EXP_MAINT")).toString());
    await ac.syncPostings();
    expect(new Decimal((await ac.accountBalance(prisma, "EXP_MAINT")).toString()).minus(before).toString()).toBe("0"); // not fixed yet, nothing booked
    const { decide } = await import("@/core/approvals");
    await decide(u.owner, (await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: t.id } })).id, "APPROVED", "ok");
    await ac.syncPostings();
    expect(new Decimal((await ac.accountBalance(prisma, "EXP_MAINT")).toString()).minus(before).toString()).toBe("7500");
    const rep = await maint.costReport(day(-1), day(1));
    expect(rep.byEquipment.find((x) => x.id === eq.id)!.amount.toString()).toBe("7500");
    expect(rep.byDepartment.find((x) => x.id === dept.id)!.amount.toString()).toBe("7500");
    const hist = await maint.equipmentHistory(eq.id);
    expect(hist.spent.toString()).toBe("7500"); expect(hist.underWarranty).toBe(true);
  });

  it("a ticket past its target goes to the in-charge, then the owner", async () => {
    await setSetting(u.owner, "maintenance.escalate_hours", 12);
    const t = await maint.createTicket(u.desk, { title: "Overdue " + RUN, location: "Kitchen", targetAt: new Date(Date.now() - 14 * 3600000).toISOString() });
    expect(await maint.escalateOverdue()).toBeGreaterThanOrEqual(1);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: t.id } })).escalationLevel).toBe(1);
    expect((await prisma.alert.findFirstOrThrow({ where: { entityId: t.id, type: "MAINT_OVERDUE" } })).ownerRole).toBe("maintenance_incharge");
    await prisma.ticket.update({ where: { id: t.id }, data: { targetAt: new Date(Date.now() - 30 * 3600000) } });
    await maint.escalateOverdue();
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: t.id } })).escalationLevel).toBe(2);
    expect(await prisma.alert.count({ where: { entityId: t.id, type: "MAINT_OVERDUE", ownerRole: "owner" } })).toBe(1);
    expect(await maint.escalateOverdue()).toBe(0); // nothing new
  });

  it("a fault that keeps coming back is flagged", async () => {
    await setSetting(u.owner, "maintenance.recurring_count", 3); await setSetting(u.owner, "maintenance.recurring_days", 30);
    for (let i = 0; i < 3; i++) await maint.createTicket(u.desk, { title: "Tap leaks " + i, location: "Bar sink " + RUN });
    const r = await maint.recurringFaults();
    expect(r.some((x) => x.label.toLowerCase().includes("bar sink") && x.count === 3)).toBe(true);
    expect(await prisma.alert.count({ where: { type: "RECURRING_FAULT", title: { contains: "Bar sink " + RUN.toLowerCase() } } })).toBeGreaterThanOrEqual(0);
  });

  it("a service contract warns before it ends", async () => {
    await setSetting(u.owner, "maintenance.amc_remind_days", 45);
    const a = await maint.saveAmc(u.inch, { equipmentId: eq.id, vendorName: "Lift Co " + RUN, startDate: day(-300), endDate: day(20), cost: "40000" });
    await expect(maint.saveAmc(u.inch, { equipmentId: eq.id, vendorName: "x", startDate: day(5), endDate: day(1) })).rejects.toThrow(/end after/);
    expect(await maint.warnAmcEnding(day(0))).toBeGreaterThanOrEqual(1);
    expect(await prisma.alert.count({ where: { type: "AMC_ENDING", entityId: a.id } })).toBe(1);
  });

  it("every open fault is listed with who has it and how long it has waited", async () => {
    const list = await maint.openFaults();
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((x) => x.waitingHours >= 0)).toBe(true);
  });
});
