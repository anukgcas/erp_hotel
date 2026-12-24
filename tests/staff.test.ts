import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Decimal from "decimal.js";
import { prisma } from "@/core/db";
import { decide } from "@/core/approvals";
import { setSetting } from "@/core/settings";
import { todayStr } from "@/core/dates";
import { staff as st, accounts as ac, hk } from "@/modules";
import { makeUser } from "./helpers";

const RUN = Date.now().toString(36).toUpperCase();
let u: Record<string, any> = {};
let dev: any, devKey: string, dept: any, shift: any, e1: any, e2: any, e3: any;
const approve = async (entityId: string, by = u.owner, ok = true) => decide(by, (await prisma.approvalRequest.findFirstOrThrow({ where: { entityId }, orderBy: { createdAt: "desc" } })).id, ok ? "APPROVED" : "REJECTED", "ok");
const punch = (userId: string, date: string, time: string) => ({ userId, at: `${date}T${time}:00+05:30` });
const bal = async (k: string) => new Decimal((await ac.accountBalance(prisma, k)).toString());

beforeAll(async () => {
  u.hr = await makeUser("st_hr", ["hr"]); u.owner = await makeUser("st_owner", ["owner"]); u.acct = await makeUser("st_acct", ["accountant"]);
  u.emp1 = await makeUser("st_emp1", ["employee"]); u.emp2 = await makeUser("st_emp2", ["employee"]); u.emp3 = await makeUser("st_emp3", ["employee"]);
  dept = await prisma.department.create({ data: { code: "ST" + RUN.slice(-8), name: "Staff test " + RUN } });
  const mk = (n: string, user: any, bio: string, sal: string) => prisma.employee.create({ data: { code: "ST" + n + RUN, name: "Emp" + n + " " + RUN, departmentId: dept.id, monthlySalary: sal, userId: user.id, biometricId: bio + RUN } });
  e1 = await mk("1", u.emp1, "b1", "31000"); e2 = await mk("2", u.emp2, "b2", "20000"); e3 = await mk("3", u.emp3, "b3", "20000");
  const r = await st.registerDevice(u.hr, "DEV" + RUN, "Front gate"); dev = r.device; devKey = r.key;
  shift = await st.saveShift(u.hr, { code: "S" + RUN, name: "General", startTime: "09:00", endTime: "18:00", graceMinutes: 10 });
});
afterAll(async () => { for (const k of ["attendance.full_day_minutes", "attendance.half_day_minutes", "leave.max_per_department_per_day", "payroll.days_basis"]) await setSetting(u.owner, k, null); });

describe("attendance device", () => {
  it("only a device with the right key can send punches; resends and unknown numbers are handled", async () => {
    await expect(st.ingestPunches("DEV" + RUN, "wrong", [])).rejects.toThrow(/not recognised/);
    await expect(st.ingestPunches("NOPE", devKey, [])).rejects.toThrow(/not recognised/);
    expect((await prisma.biometricDevice.findUniqueOrThrow({ where: { id: dev.id } })).keyHash).not.toContain(devKey);
    const p = [punch("b1" + RUN, "2025-03-03", "09:25"), punch("b1" + RUN, "2025-03-03", "18:05"), punch("ghost" + RUN, "2025-03-03", "09:00")];
    expect(await st.ingestPunches("DEV" + RUN, devKey, p)).toEqual({ added: 3, duplicate: 0, unknown: 1 });
    expect(await st.ingestPunches("DEV" + RUN, devKey, p)).toEqual({ added: 0, duplicate: 3, unknown: 0 });
    await expect(st.ingestPunches("DEV" + RUN, devKey, [{ userId: "b1" + RUN, at: "2999-01-01T09:00:00Z" }])).rejects.toThrow(/future/);
    await expect(prisma.attendancePunch.deleteMany({ where: { deviceId: dev.id } })).rejects.toThrow();
    expect(await prisma.alert.count({ where: { type: "UNKNOWN_DEVICE_USER", dedupeKey: { contains: dev.id } } })).toBe(1);
  });

  it("a device we have to ask is read through the adapter", async () => {
    await prisma.mockExternal.create({ data: { system: "biometric", direction: "IN", target: "DEV" + RUN, kind: "PUNCH", payload: { deviceUserId: "b2" + RUN, at: new Date(Date.now() - 3600000).toISOString() } } });
    const r = await st.pullFromDevice("DEV" + RUN);
    expect(r.added).toBe(1);
    const again = await st.pullFromDevice("DEV" + RUN);
    expect(again.added).toBe(0);
  });
});

describe("daily attendance worked out from punches", () => {
  it("late, missing, absent, weekly off and leave are told apart; nothing is typed", async () => {
    await st.setRoster(u.hr, e1.id, "2025-03-03", shift.id);
    await st.setRoster(u.hr, e2.id, "2025-03-03", null); // weekly off
    expect((await st.computeDay(e1.id, "2025-03-03")).status).toBe("LATE");
    expect((await st.computeDay(e1.id, "2025-03-03")).lateMinutes).toBe(15); // 09:25 against 09:00 + 10 minutes' grace
    expect((await st.computeDay(e2.id, "2025-03-03")).status).toBe("WEEKOFF");
    expect((await st.computeDay(e3.id, "2025-03-03")).status).toBe("ABSENT");
    await st.ingestPunches("DEV" + RUN, devKey, [punch("b3" + RUN, "2025-03-04", "09:00")]);
    expect((await st.computeDay(e3.id, "2025-03-04")).status).toBe("MISSING_PUNCH");
    // leave
    const lt = await st.saveLeaveType(u.hr, { code: "CL" + RUN, name: "Casual", paid: true, yearlyQuota: "6" });
    const lr = await st.requestLeave(u.emp3, e3.id, { typeId: lt.id, fromDate: "2025-03-05", toDate: "2025-03-05", reason: "Family function" });
    expect((await st.computeDay(e3.id, "2025-03-05")).status).toBe("ABSENT"); // not approved yet
    await approve(lr.id);
    expect((await st.computeDay(e3.id, "2025-03-05")).status).toBe("LEAVE");
  });

  it("full and half days follow the hotel's own hours", async () => {
    await setSetting(u.owner, "attendance.full_day_minutes", 480); await setSetting(u.owner, "attendance.half_day_minutes", 240);
    await st.ingestPunches("DEV" + RUN, devKey, [punch("b2" + RUN, "2025-03-10", "09:00"), punch("b2" + RUN, "2025-03-10", "13:30"), punch("b3" + RUN, "2025-03-10", "09:00"), punch("b3" + RUN, "2025-03-10", "12:30"), punch("b1" + RUN, "2025-03-10", "09:00"), punch("b1" + RUN, "2025-03-10", "17:30")]);
    expect((await st.computeDay(e2.id, "2025-03-10")).status).toBe("HALF_DAY");
    expect((await st.computeDay(e3.id, "2025-03-10")).status).toBe("ABSENT");
    expect((await st.computeDay(e1.id, "2025-03-10")).status).toBe("PRESENT");
    await setSetting(u.owner, "attendance.full_day_minutes", null); await setSetting(u.owner, "attendance.half_day_minutes", null);
  });

  it("a manual correction needs a reason and an approval, and then shows as corrected", async () => {
    await expect(st.requestCorrection(u.hr, { employeeId: e3.id, date: "2025-03-04", newOut: "2025-03-04T18:00:00+05:30", reason: "" })).rejects.toThrow(/reason/);
    const c = await st.requestCorrection(u.hr, { employeeId: e3.id, date: "2025-03-04", newOut: "2025-03-04T18:00:00+05:30", reason: "Forgot to punch out" });
    expect((await st.computeDay(e3.id, "2025-03-04")).status).toBe("MISSING_PUNCH"); // nothing changes before approval
    await expect(decide(u.hr, (await prisma.approvalRequest.findFirstOrThrow({ where: { entityId: c.id } })).id, "APPROVED", "")).rejects.toThrow(); // not your own
    await approve(c.id);
    const day = await st.computeDay(e3.id, "2025-03-04");
    expect(day.status).toBe("PRESENT"); expect(day.corrected).toBe(true);
  });

  it("who is on duty now follows today's punches", async () => {
    await prisma.attendancePunch.create({ data: { deviceId: dev.id, deviceUserId: "b1" + RUN, employeeId: e1.id, punchedAt: new Date() } });
    expect((await st.onDutyNow()).some((x) => x.employee.id === e1.id)).toBe(true);
    expect((await st.onDutyNow()).some((x) => x.employee.id === e3.id)).toBe(false);
  });
});

describe("leave and advances", () => {
  it("leave cannot overlap, cannot exceed the quota, and warns about crowding", async () => {
    const lt = await st.saveLeaveType(u.hr, { code: "SL" + RUN, name: "Sick", paid: true, yearlyQuota: "2" });
    await expect(st.requestLeave(u.emp1, e2.id, { typeId: lt.id, fromDate: "2025-06-02", toDate: "2025-06-02", reason: "x" })).rejects.toThrow(/only for yourself/);
    await expect(st.requestLeave(u.emp1, e1.id, { typeId: lt.id, fromDate: "2025-06-02", toDate: "2025-06-04", reason: "flu" })).rejects.toThrow(/left this year/);
    await setSetting(u.owner, "leave.max_per_department_per_day", 1);
    const a = await st.requestLeave(u.emp1, e1.id, { typeId: lt.id, fromDate: "2025-06-02", toDate: "2025-06-02", reason: "flu" });
    const b = await st.requestLeave(u.emp2, e2.id, { typeId: lt.id, fromDate: "2025-06-02", toDate: "2025-06-02", reason: "fever" });
    expect(a.conflictNote).toBeNull();
    expect(b.conflictNote).toMatch(/2 people/);
    await expect(st.requestLeave(u.emp1, e1.id, { typeId: lt.id, fromDate: "2025-06-02", toDate: "2025-06-02", reason: "again" })).rejects.toThrow(/already have leave/);
    await approve(b.id, u.owner, false);
    expect((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("REJECTED");
    expect((await st.leaveBalance(e2.id, lt.id, 2025)).left.toString()).toBe("2"); // a rejected request uses nothing
    await setSetting(u.owner, "leave.max_per_department_per_day", null);
  });

  it("a salary advance is limited, needs approval, and is paid out only after it", async () => {
    await expect(st.requestAdvance(u.emp1, e1.id, { amount: "100000", instalments: 3, reason: "x" })).rejects.toThrow(/three months/);
    await expect(st.requestAdvance(u.emp1, e1.id, { amount: "3000", instalments: 0, reason: "x" })).rejects.toThrow(/1 to 24/);
    const before = await bal("STAFF_ADV");
    const adv = await st.requestAdvance(u.emp1, e1.id, { amount: "3100", instalments: 3, reason: "Medical" });
    expect((await bal("STAFF_ADV")).minus(before).toString()).toBe("0");
    await approve(adv.id);
    expect((await bal("STAFF_ADV")).minus(before).toString()).toBe("3100");
    await expect(st.requestAdvance(u.emp1, e1.id, { amount: "100", instalments: 1, reason: "more" })).rejects.toThrow(/still being repaid/);
  });
});

describe("monthly salary", () => {
  let month: string, run: any;
  it("is prepared from attendance after the month ends, and stops if a leaving time is missing", async () => {
    await prisma.employee.updateMany({ where: { code: { not: { contains: RUN } }, status: "ACTIVE" }, data: { status: "LEFT" } });
    // a month of 31 days in the past that no earlier run used (175 possible)
    const slots = [...Array(25).keys()].flatMap((i) => ["01", "03", "05", "07", "08", "10", "12"].map((m) => `${2001 + i}-${m}`));
    const used = new Set((await prisma.payrollRun.findMany({ select: { month: true } })).map((r) => r.month));
    month = slots.filter((m) => !used.has(m))[Math.floor(Math.random() * 5)];
    if (!month) throw new Error("no free test month left");
    await expect(st.preparePayroll(u.hr, todayStr().slice(0, 7))).rejects.toThrow(/after the month has ended/);
    // everyone works every day 09:00-18:00 except: e2 absent on 3 days, e3 forgot to punch out on day 1
    const rows: any[] = [];
    for (let day = 1; day <= 31; day++) {
      const ds = `${month}-${String(day).padStart(2, "0")}`;
      for (const [emp, bio] of [[e1, "b1"], [e2, "b2"], [e3, "b3"]] as const) {
        if (emp === e2 && day <= 3) continue;
        rows.push({ deviceId: dev.id, deviceUserId: bio + RUN, employeeId: emp.id, punchedAt: new Date(`${ds}T09:00:00+05:30`) });
        if (!(emp === e3 && day === 1)) rows.push({ deviceId: dev.id, deviceUserId: bio + RUN, employeeId: emp.id, punchedAt: new Date(`${ds}T18:00:00+05:30`) });
      }
    }
    await prisma.attendancePunch.createMany({ data: rows });
    await expect(st.preparePayroll(u.hr, month)).rejects.toThrow(/missing leaving time/);
    const c = await st.requestCorrection(u.hr, { employeeId: e3.id, date: `${month}-01`, newOut: `${month}-01T18:00:00+05:30`, reason: "Forgot to punch out" });
    await approve(c.id);
    run = await st.preparePayroll(u.hr, month);
    expect((await prisma.payrollRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe("DRAFT");
    await expect(st.preparePayroll(u.hr, month)).rejects.toThrow(/already prepared/);
  });

  it("pay follows days present, the advance is taken in instalments, and deductions need a reason", async () => {
    const slips = await prisma.payslip.findMany({ where: { runId: run.id } });
    const s = (e: any) => slips.find((x) => x.employeeId === e.id)!;
    expect(s(e1).earned.toString()).toBe("31000"); // all 31 days
    expect(s(e1).advanceDeduction.toString()).toBe("1033.33"); // 3100 / 3
    expect(s(e1).net.toString()).toBe("29966.67");
    expect(s(e2).paidDays.toString()).toBe("28"); // 3 days absent
    expect(s(e2).earned.toString()).toBe((20000 * 28 / 31).toFixed(2));
    expect(s(e3).earned.toString()).toBe("20000");
    await expect(st.setOtherDeduction(u.hr, s(e3).id, "500", "")).rejects.toThrow(/what the deduction/);
    await st.setOtherDeduction(u.hr, s(e3).id, "500", "Uniform damage");
    expect((await prisma.payslip.findUniqueOrThrow({ where: { id: s(e3).id } })).net.toString()).toBe("19500");
    expect((await prisma.payrollRun.findUniqueOrThrow({ where: { id: run.id } })).total.toString()).toBe(new Decimal(29966.67).plus((20000 * 28 / 31).toFixed(2)).plus(19500).toString());
  });

  it("HR checks, management approves, then it is paid and the books and advance follow; payslips freeze", async () => {
    await expect(st.submitPayroll(u.hr, run.id)).rejects.toThrow(/check the month first/);
    await st.checkPayroll(u.hr, run.id);
    await st.submitPayroll(u.hr, run.id);
    await expect(st.payPayroll(u.acct, run.id, "BANK")).rejects.toThrow(/approve the month/);
    await approve(run.id);
    const sal = await bal("EXP_SALARY"), adv = await bal("STAFF_ADV");
    await st.payPayroll(u.acct, run.id, "BANK");
    expect((await bal("EXP_SALARY")).minus(sal).toString()).toBe("69064.52");
    expect(adv.minus(await bal("STAFF_ADV")).toString()).toBe("1033.33");
    expect((await prisma.salaryAdvance.findFirstOrThrow({ where: { employeeId: e1.id } })).recovered.toString()).toBe("1033.33");
    const slip = await prisma.payslip.findFirstOrThrow({ where: { runId: run.id, employeeId: e1.id } });
    await expect(prisma.payslip.update({ where: { id: slip.id }, data: { net: "99999" } })).rejects.toThrow(/approved/);
    expect((await ac.trialBalance("2999-12-31")).balanced).toBe(true);
  });

  it("each person sees only their own payslip; salary figures need the permission", async () => {
    const slip = await prisma.payslip.findFirstOrThrow({ where: { runId: run.id, employeeId: e1.id } });
    expect((await st.payslipFor(u.emp1, slip.id)).slip.id).toBe(slip.id);
    await expect(st.payslipFor(u.emp2, slip.id)).rejects.toThrow(/cannot see/);
    expect((await st.payslipFor(u.acct, slip.id)).slip.id).toBe(slip.id);
  });
});

describe("leaving and performance", () => {
  it("leaving needs the whole checklist; then the person is marked as left and loses access", async () => {
    await st.startExit(u.hr, e3.id);
    await expect(st.completeExit(u.hr, e3.id, { lastDay: "2025-12-31", finalPayment: "0" })).rejects.toThrow(/Finish the checklist/);
    const n = ((await prisma.exitChecklist.findUniqueOrThrow({ where: { employeeId: e3.id } })).items as any[]).length;
    for (let i = 0; i < n; i++) await st.tickExitItem(u.hr, e3.id, i, true);
    await st.completeExit(u.hr, e3.id, { lastDay: "2025-12-31", finalPayment: "12000" });
    expect((await prisma.employee.findUniqueOrThrow({ where: { id: e3.id } })).status).toBe("LEFT");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.emp3.id } })).active).toBe(false);
  });

  it("performance shows attendance and finished work", async () => {
    const p = await st.performance(e1.id, "2025-03-01", "2025-03-31");
    expect(p.attendancePct).not.toBeNull();
    expect(p.lateDays).toBeGreaterThanOrEqual(1);
    expect(p.cleaning).toEqual({ total: 0, done: 0 });
    void hk;
  });
});
