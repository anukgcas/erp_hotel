import Decimal from "decimal.js";
import { createHash, randomBytes } from "node:crypto";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { addDays, d, iso, now, todayStr } from "@/core/dates";
import { requestApproval, registerApprovalHandler, registerClosedHandler } from "@/core/approvals";
import type { SessionUser } from "@/core/auth";
import { adapters } from "@/adapters";
import { postVoucher, istDate } from "../accounts";

export class StaffError extends Error {}
type Who = { id: string; name: string };
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const IST = 330 * 60000;
const istTime = (t: Date) => new Date(t.getTime() + IST);
const hhmm = (t: Date) => { const x = istTime(t); return x.getUTCHours() * 60 + x.getUTCMinutes(); };
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const at = (dateStr: string, hhmmStr: string) => new Date(`${dateStr}T${hhmmStr}:00+05:30`);

// ---------------------------------------------------------------- attendance devices and punches
export async function registerDevice(who: Who, code: string, name: string) {
  if (!code.trim() || !name.trim()) throw new StaffError("Device code and name are required");
  const key = randomBytes(18).toString("base64url");
  const device = await prisma.$transaction(async (tx) => {
    const dv = await tx.biometricDevice.create({ data: { code: code.trim(), name: name.trim(), keyHash: sha(key) } });
    await audit(tx, who, { action: "device.register", entity: "BiometricDevice", entityId: dv.id, newValue: { code: dv.code } });
    return dv;
  });
  return { device, key }; // the key is shown once and only its hash is kept
}
export async function rotateDeviceKey(who: Who, deviceId: string) {
  const key = randomBytes(18).toString("base64url");
  await prisma.$transaction(async (tx) => { await tx.biometricDevice.update({ where: { id: deviceId }, data: { keyHash: sha(key) } }); await audit(tx, who, { action: "device.rotate_key", entity: "BiometricDevice", entityId: deviceId }); });
  return key;
}

// A device pushes what it recorded. Punches already received are skipped, so a resend is harmless.
export async function ingestPunches(deviceCode: string, key: string, punches: { userId: string; at: string }[]) {
  const dv = await prisma.biometricDevice.findUnique({ where: { code: deviceCode } });
  if (!dv || !dv.active || dv.keyHash !== sha(key || "")) throw new StaffError("Device not recognised");
  return storePunches(dv.id, punches.map((p) => ({ deviceUserId: String(p.userId), at: p.at })));
}
async function storePunches(deviceId: string, punches: { deviceUserId: string; at: string }[]) {
  let added = 0, duplicate = 0, unknown = 0;
  const emps = await prisma.employee.findMany({ where: { biometricId: { not: null } }, select: { id: true, biometricId: true } });
  const byBio = new Map(emps.map((e) => [e.biometricId!, e.id]));
  for (const p of punches) {
    const t = new Date(p.at);
    if (isNaN(t.getTime())) throw new StaffError(`Bad time "${p.at}"`);
    if (t.getTime() > Date.now() + 10 * 60000) throw new StaffError("A punch is dated in the future. Check the device clock.");
    const empId = byBio.get(p.deviceUserId) ?? null;
    try { await prisma.attendancePunch.create({ data: { deviceId, deviceUserId: p.deviceUserId, employeeId: empId, punchedAt: t } }); added++; if (!empId) unknown++; }
    catch (e: any) { if (e?.code === "P2002") duplicate++; else throw e; }
  }
  await prisma.biometricDevice.update({ where: { id: deviceId }, data: { lastSeenAt: new Date() } });
  if (unknown) await prisma.$transaction((tx) => raiseAlert(tx, { type: "UNKNOWN_DEVICE_USER", severity: "LOW", title: `${unknown} punch(es) from a device number not linked to any employee`, detail: "Link the number on the staff record, then the punches count.", dedupeKey: `unknown-bio:${deviceId}:${todayStr()}`, ownerRole: "hr" }));
  return { added, duplicate, unknown };
}
export async function pullFromDevice(deviceCode: string) {
  const dv = await prisma.biometricDevice.findUniqueOrThrow({ where: { code: deviceCode } });
  const since = new Date(Date.now() - 7 * 86400000);
  const raw = await adapters().biometric.pullPunches(deviceCode, since);
  return storePunches(dv.id, raw);
}
// Punches that arrived before the person was linked to a device number get linked now.
export async function relinkPunches() {
  const emps = await prisma.employee.findMany({ where: { biometricId: { not: null } }, select: { id: true, biometricId: true } });
  let n = 0;
  for (const e of emps) { const r = await prisma.$executeRaw`UPDATE "AttendancePunch" SET "employeeId" = ${e.id} WHERE "employeeId" IS NULL AND "deviceUserId" = ${e.biometricId}`; n += Number(r); }
  return n;
}

// ---------------------------------------------------------------- roster
export async function saveShift(who: Who, s: { code: string; name: string; startTime: string; endTime: string; graceMinutes?: number }) {
  if (!/^\d\d:\d\d$/.test(s.startTime) || !/^\d\d:\d\d$/.test(s.endTime)) throw new StaffError("Times look like 09:30");
  return prisma.$transaction(async (tx) => {
    const data = { name: s.name.trim(), startTime: s.startTime, endTime: s.endTime, graceMinutes: s.graceMinutes ?? 0 };
    const row = await tx.shift.upsert({ where: { code: s.code.trim() }, create: { code: s.code.trim(), ...data }, update: data });
    await audit(tx, who, { action: "shift.save", entity: "Shift", entityId: row.id, newValue: data }); return row;
  });
}
// shiftId null = weekly off
export async function setRoster(who: Who, employeeId: string, date: string, shiftId: string | null) {
  await prisma.$transaction(async (tx) => {
    await tx.rosterEntry.upsert({ where: { employeeId_date: { employeeId, date: d(date) } }, create: { employeeId, date: d(date), shiftId }, update: { shiftId } });
    await audit(tx, who, { action: "roster.set", entity: "Employee", entityId: employeeId, newValue: { date, shiftId } });
  });
}

// ---------------------------------------------------------------- daily attendance (worked out, never typed)
async function leaveOn(employeeId: string, date: Date) {
  return prisma.leaveRequest.findFirst({ where: { employeeId, status: "APPROVED", fromDate: { lte: date }, toDate: { gte: date } } });
}
export async function computeDay(employeeId: string, dateStr: string) {
  const date = d(dateStr);
  const emp = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
  const roster = await prisma.rosterEntry.findUnique({ where: { employeeId_date: { employeeId, date } } });
  const shift = roster?.shiftId ? await prisma.shift.findUnique({ where: { id: roster.shiftId } }) : null;
  const night = !!shift && toMin(shift.endTime) <= toMin(shift.startTime);
  const from = night ? at(dateStr, "12:00") : at(dateStr, "00:00"), to = new Date(from.getTime() + 86400000);
  const punches = await prisma.attendancePunch.findMany({ where: { employeeId, punchedAt: { gte: from, lt: to } }, orderBy: { punchedAt: "asc" } });
  let firstIn: Date | null = punches[0]?.punchedAt ?? null, lastOut: Date | null = punches.length > 1 ? punches[punches.length - 1].punchedAt : null;
  let status: string; let late = 0; let corrected = false;
  const fullMin = await getSetting<number | null>("attendance.full_day_minutes"), halfMin = await getSetting<number | null>("attendance.half_day_minutes");
  const corr = await prisma.attendanceCorrection.findFirst({ where: { employeeId, date, status: "APPROVED" }, orderBy: { createdAt: "desc" } });
  if (corr?.newIn) firstIn = corr.newIn; if (corr?.newOut) lastOut = corr.newOut; if (corr) corrected = true;
  const leave = await leaveOn(employeeId, date);
  const minutes = firstIn && lastOut ? Math.max(0, Math.round((lastOut.getTime() - firstIn.getTime()) / 60000)) : 0;
  if (corr?.newStatus) status = corr.newStatus;
  else if (leave && !punches.length) status = (await prisma.leaveType.findUniqueOrThrow({ where: { id: leave.typeId } })).paid ? "LEAVE" : "UNPAID_LEAVE";
  else if (roster && !roster.shiftId && !punches.length) status = "WEEKOFF";
  else if (!firstIn) status = "ABSENT";
  else if (!lastOut) status = "MISSING_PUNCH";
  else {
    status = "PRESENT";
    if (fullMin != null && minutes < fullMin) status = halfMin != null && minutes >= halfMin ? "HALF_DAY" : "ABSENT";
    if (shift && status === "PRESENT" && !night) { const l = hhmm(firstIn) - (toMin(shift.startTime) + shift.graceMinutes); if (l > 0) { late = l; status = "LATE"; } }
  }
  const data = { firstIn, lastOut, minutes, status, lateMinutes: late, corrected };
  void emp;
  return prisma.attendanceDay.upsert({ where: { employeeId_date: { employeeId, date } }, create: { employeeId, date, ...data }, update: data });
}
export async function computeAttendance(dateStr: string) {
  const emps = await prisma.employee.findMany({ where: { status: "ACTIVE", OR: [{ joinDate: null }, { joinDate: { lte: d(dateStr) } }] }, select: { id: true } });
  let n = 0; const missing: string[] = [];
  for (const e of emps) { const r = await computeDay(e.id, dateStr); n++; if (r.status === "MISSING_PUNCH") missing.push(e.id); }
  if (dateStr < todayStr()) for (const id of missing) {
    const emp = await prisma.employee.findUniqueOrThrow({ where: { id } });
    await prisma.$transaction((tx) => raiseAlert(tx, { type: "ATTENDANCE_MISSING", severity: "LOW", title: `${emp.name} has an arrival but no leaving time on ${dateStr}`, detail: "Ask for a correction with a reason.", entityType: "Employee", entityId: id, dedupeKey: `att-missing:${id}:${dateStr}`, ownerRole: "hr" }));
  }
  return n;
}
export async function onDutyNow() {
  const emps = await prisma.employee.findMany({ where: { status: "ACTIVE" }, include: { department: true } });
  const since = new Date(Date.now() - 16 * 3600000);
  const out = [];
  for (const e of emps) {
    const ps = await prisma.attendancePunch.findMany({ where: { employeeId: e.id, punchedAt: { gte: since } }, orderBy: { punchedAt: "asc" } });
    // punches alternate in, out, in, out; an odd count means the person is in
    const today = ps.filter((p) => iso(istTime(p.punchedAt)) === iso(istTime(new Date())));
    if (today.length % 2 === 1) out.push({ employee: e, since: today[today.length - 1].punchedAt });
  }
  return out;
}

export async function requestCorrection(user: SessionUser, c: { employeeId: string; date: string; newIn?: string; newOut?: string; newStatus?: string; reason: string }) {
  if (!c.reason.trim()) throw new StaffError("A reason is required");
  if (!c.newIn && !c.newOut && !c.newStatus) throw new StaffError("Say what should be corrected");
  if (c.newStatus && !["PRESENT", "HALF_DAY", "ABSENT", "LEAVE", "UNPAID_LEAVE", "WEEKOFF"].includes(c.newStatus)) throw new StaffError("Unknown status");
  if (d(c.date) > d(todayStr())) throw new StaffError("You cannot correct a future day");
  return prisma.$transaction(async (tx) => {
    const row = await tx.attendanceCorrection.create({ data: { employeeId: c.employeeId, date: d(c.date), newIn: c.newIn ? new Date(c.newIn) : null, newOut: c.newOut ? new Date(c.newOut) : null, newStatus: c.newStatus || null, reason: c.reason.trim(), requestedById: user.id } });
    const ar = await requestApproval(user, { actionType: "staff.attendance_correction", reason: c.reason, entityType: "AttendanceCorrection", entityId: row.id }, tx);
    await tx.attendanceCorrection.update({ where: { id: row.id }, data: { approvalRequestId: ar.id } });
    return row;
  });
}

// ---------------------------------------------------------------- leave
export async function saveLeaveType(who: Who, t: { code: string; name: string; paid: boolean; yearlyQuota: string }) {
  return prisma.$transaction(async (tx) => {
    const data = { name: t.name.trim(), paid: t.paid, yearlyQuota: new Decimal(t.yearlyQuota || "0") };
    const row = await tx.leaveType.upsert({ where: { code: t.code.trim() }, create: { code: t.code.trim(), ...data }, update: data });
    await audit(tx, who, { action: "leave_type.save", entity: "LeaveType", entityId: row.id, newValue: { ...data, yearlyQuota: data.yearlyQuota.toString() } }); return row;
  });
}
export async function leaveBalance(employeeId: string, typeId: string, year: number) {
  const t = await prisma.leaveType.findUniqueOrThrow({ where: { id: typeId } });
  const used = await prisma.leaveRequest.aggregate({ _sum: { days: true }, where: { employeeId, typeId, status: { in: ["APPROVED", "PENDING"] }, fromDate: { gte: d(`${year}-01-01`), lte: d(`${year}-12-31`) } } });
  return { quota: dec(t.yearlyQuota), used: dec(used._sum.days), left: dec(t.yearlyQuota).minus(dec(used._sum.days)) };
}
export async function requestLeave(user: SessionUser, employeeId: string, l: { typeId: string; fromDate: string; toDate: string; reason: string; halfDay?: boolean }) {
  const emp = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
  if (emp.userId !== user.id && !user.permissions.has("staff:leave")) throw new StaffError("You can apply only for yourself");
  if (!l.reason.trim()) throw new StaffError("Say the reason");
  const from = d(l.fromDate), to = d(l.toDate);
  if (to < from) throw new StaffError("The last day is before the first day");
  const days = l.halfDay ? new Decimal(0.5) : new Decimal(Math.round((to.getTime() - from.getTime()) / 86400000) + 1);
  if (l.halfDay && +from !== +to) throw new StaffError("A half day is one day");
  return prisma.$transaction(async (tx) => {
    const type = await tx.leaveType.findUniqueOrThrow({ where: { id: l.typeId } });
    if (!type.active) throw new StaffError("This leave type is not in use");
    const overlap = await tx.leaveRequest.findFirst({ where: { employeeId, status: { in: ["APPROVED", "PENDING"] }, fromDate: { lte: to }, toDate: { gte: from } } });
    if (overlap) throw new StaffError("You already have leave on some of these days");
    if (dec(type.yearlyQuota).gt(0)) { const b = await leaveBalance(employeeId, l.typeId, from.getUTCFullYear()); if (days.gt(b.left)) throw new StaffError(`Only ${b.left.toString()} day(s) of ${type.name} left this year`); }
    // warn the approver when too many of one department are away on the same days
    let conflictNote: string | null = null;
    const max = await getSetting<number | null>("leave.max_per_department_per_day", tx);
    if (max != null && emp.departmentId) {
      const mates = await tx.leaveRequest.findMany({ where: { status: { in: ["APPROVED", "PENDING"] }, fromDate: { lte: to }, toDate: { gte: from }, employeeId: { not: employeeId } } });
      const ids = new Set((await tx.employee.findMany({ where: { departmentId: emp.departmentId, id: { in: mates.map((m) => m.employeeId) } }, select: { id: true } })).map((e) => e.id));
      for (let t = from.getTime(); t <= to.getTime(); t += 86400000) {
        const n = mates.filter((m) => ids.has(m.employeeId) && m.fromDate.getTime() <= t && m.toDate.getTime() >= t).length + 1;
        if (n > max) { conflictNote = `${n} people of this department would be away on ${iso(new Date(t))} (limit ${max}).`; break; }
      }
    }
    const row = await tx.leaveRequest.create({ data: { employeeId, typeId: l.typeId, fromDate: from, toDate: to, days, reason: l.reason.trim(), conflictNote } });
    const ar = await requestApproval(user, { actionType: "staff.leave", reason: `${emp.name}: ${type.name} ${l.fromDate} to ${l.toDate}. ${l.reason}${conflictNote ? " WARNING: " + conflictNote : ""}`, amount: days, entityType: "LeaveRequest", entityId: row.id }, tx);
    await tx.leaveRequest.update({ where: { id: row.id }, data: { approvalRequestId: ar.id } });
    return row;
  });
}

// ---------------------------------------------------------------- salary advance
export async function requestAdvance(user: SessionUser, employeeId: string, a: { amount: string; instalments: number; reason: string; method?: "CASH" | "BANK" }) {
  const emp = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
  if (emp.userId !== user.id && !user.permissions.has("staff:leave")) throw new StaffError("You can apply only for yourself");
  const amount = new Decimal(a.amount || "NaN").toDecimalPlaces(2);
  if (!amount.isFinite() || amount.lte(0)) throw new StaffError("Amount must be more than zero");
  if (!Number.isInteger(a.instalments) || a.instalments < 1 || a.instalments > 24) throw new StaffError("Repay over 1 to 24 months");
  if (!a.reason.trim()) throw new StaffError("Say the reason");
  return prisma.$transaction(async (tx) => {
    const out = await tx.salaryAdvance.findFirst({ where: { employeeId, status: "APPROVED" } });
    if (out) throw new StaffError("An earlier advance is still being repaid");
    if (emp.monthlySalary && amount.gt(dec(emp.monthlySalary).times(3))) throw new StaffError("An advance cannot be more than three months' salary");
    const row = await tx.salaryAdvance.create({ data: { employeeId, amount, instalments: a.instalments, reason: a.reason.trim() } });
    const ar = await requestApproval(user, { actionType: "staff.salary_advance", reason: `${emp.name}: ${a.reason}`, amount, entityType: "SalaryAdvance", entityId: row.id, payload: { method: a.method ?? "CASH" } }, tx);
    await tx.salaryAdvance.update({ where: { id: row.id }, data: { approvalRequestId: ar.id } });
    return row;
  });
}

// ---------------------------------------------------------------- monthly salary
const monthEnd = (m: string) => { const f = d(m + "-01"); return new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + 1, 0)); };
const PAID_WEIGHT: Record<string, number> = { PRESENT: 1, LATE: 1, HALF_DAY: 0.5, WEEKOFF: 1, LEAVE: 1, UNPAID_LEAVE: 0, ABSENT: 0, MISSING_PUNCH: 0 };

export async function preparePayroll(user: SessionUser, month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new StaffError("Month looks like 2026-11");
  const first = d(month + "-01"), last = monthEnd(month);
  if (last >= d(todayStr())) throw new StaffError("Salary is prepared after the month has ended");
  if (await prisma.payrollRun.findUnique({ where: { month } })) throw new StaffError("Salary for this month is already prepared");
  const emps = await prisma.employee.findMany({ where: { status: "ACTIVE", monthlySalary: { not: null }, OR: [{ joinDate: null }, { joinDate: { lte: last } }] }, include: { department: true } });
  // every day must be worked out, and no day may be left with an arrival but no leaving time
  const days = Array.from({ length: last.getUTCDate() }, (_, i) => iso(addDays(first, i)));
  for (const ds of days) await computeAttendance(ds);
  const missing = await prisma.attendanceDay.findMany({ where: { status: "MISSING_PUNCH", date: { gte: first, lte: last }, employeeId: { in: emps.map((e) => e.id) } } });
  if (missing.length) {
    const names = new Map(emps.map((e) => [e.id, e.name]));
    throw new StaffError(`Fix ${missing.length} day(s) with a missing leaving time first (e.g. ${names.get(missing[0].employeeId)} on ${iso(missing[0].date)}). Use a correction with a reason.`);
  }
  const basis = await getSetting<number | null>("payroll.days_basis");
  const base = basis ?? last.getUTCDate();
  return prisma.$transaction(async (tx) => {
    const run = await tx.payrollRun.create({ data: { month, preparedById: user.id } });
    let total = new Decimal(0);
    for (const e of emps) {
      const rows = await tx.attendanceDay.findMany({ where: { employeeId: e.id, date: { gte: first, lte: last } } });
      const joinOffset = e.joinDate && e.joinDate > first ? Math.round((e.joinDate.getTime() - first.getTime()) / 86400000) : 0;
      let paid = new Decimal(0); const counts: Record<string, number> = {};
      for (const r of rows) { if (e.joinDate && r.date < e.joinDate) continue; paid = paid.plus(PAID_WEIGHT[r.status] ?? 0); counts[r.status] = (counts[r.status] ?? 0) + 1; }
      if (paid.gt(base)) paid = new Decimal(base);
      const sal = dec(e.monthlySalary);
      const earned = sal.times(paid).div(base).toDecimalPlaces(2);
      const adv = await tx.salaryAdvance.findFirst({ where: { employeeId: e.id, status: "APPROVED" } });
      let advDed = new Decimal(0);
      if (adv) { const left = dec(adv.amount).minus(dec(adv.recovered)); advDed = Decimal.min(left, dec(adv.amount).div(adv.instalments).toDecimalPlaces(2), earned); }
      const net = earned.minus(advDed);
      await tx.payslip.create({ data: { runId: run.id, employeeId: e.id, monthlySalary: sal, daysInMonth: base, paidDays: paid, unpaidDays: new Decimal(base).minus(paid).minus(joinOffset).clampedTo(0, base), earned, advanceDeduction: advDed, net, detail: { counts, joinOffset, department: e.department?.name ?? null, departmentId: e.departmentId, advanceId: adv?.id ?? null } } });
      total = total.plus(net);
    }
    await tx.payrollRun.update({ where: { id: run.id }, data: { total } });
    await audit(tx, user, { action: "payroll.prepare", entity: "PayrollRun", entityId: run.id, newValue: { month, employees: emps.length, total: total.toString() } });
    return run;
  });
}
export async function setOtherDeduction(user: SessionUser, slipId: string, amount: string, note: string) {
  const a = new Decimal(amount || "0").toDecimalPlaces(2);
  if (!a.isFinite() || a.lt(0)) throw new StaffError("Deduction must be zero or more");
  if (a.gt(0) && !note.trim()) throw new StaffError("Say what the deduction is for");
  await prisma.$transaction(async (tx) => {
    const s = await tx.payslip.findUniqueOrThrow({ where: { id: slipId }, include: { run: true } });
    if (s.run.status !== "DRAFT") throw new StaffError("Only a draft can be changed");
    const net = dec(s.earned).minus(dec(s.advanceDeduction)).minus(a);
    if (net.lt(0)) throw new StaffError("The deduction is more than the pay");
    await tx.payslip.update({ where: { id: slipId }, data: { otherDeduction: a, otherNote: note.trim() || null, net } });
    const all = await tx.payslip.findMany({ where: { runId: s.runId } });
    await tx.payrollRun.update({ where: { id: s.runId }, data: { total: all.reduce((x, p) => x.plus(p.id === slipId ? net : dec(p.net)), new Decimal(0)) } });
    await audit(tx, user, { action: "payroll.deduction", entity: "Payslip", entityId: slipId, newValue: { amount: a.toString(), note } });
  });
}
export async function checkPayroll(user: SessionUser, runId: string) {
  await prisma.$transaction(async (tx) => {
    const r = await tx.payrollRun.findUniqueOrThrow({ where: { id: runId } });
    if (r.status !== "DRAFT") throw new StaffError("This month is already checked");
    await tx.payrollRun.update({ where: { id: runId }, data: { status: "CHECKED", checkedById: user.id } });
    await audit(tx, user, { action: "payroll.check", entity: "PayrollRun", entityId: runId });
  });
}
export async function submitPayroll(user: SessionUser, runId: string) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.payrollRun.findUniqueOrThrow({ where: { id: runId } });
    if (r.status !== "CHECKED") throw new StaffError("HR must check the month first");
    const ar = await requestApproval(user, { actionType: "staff.payroll", reason: `Salary for ${r.month}`, amount: dec(r.total), entityType: "PayrollRun", entityId: runId }, tx);
    await tx.payrollRun.update({ where: { id: runId }, data: { approvalRequestId: ar.id } });
    return ar;
  });
}
export async function payPayroll(user: SessionUser, runId: string, method: "BANK" | "CASH") {
  return prisma.$transaction(async (tx) => {
    const r = await tx.payrollRun.findUniqueOrThrow({ where: { id: runId }, include: { slips: true } });
    if (r.status !== "APPROVED") throw new StaffError("Management must approve the month before it is paid");
    const byDept = new Map<string | null, Decimal>(); let adv = new Decimal(0), other = new Decimal(0), net = new Decimal(0);
    for (const s of r.slips) {
      const dept = ((s.detail as any).departmentId as string | null) ?? null;
      byDept.set(dept, (byDept.get(dept) ?? new Decimal(0)).plus(dec(s.earned)));
      adv = adv.plus(dec(s.advanceDeduction)); other = other.plus(dec(s.otherDeduction)); net = net.plus(dec(s.net));
      const aid = (s.detail as any).advanceId as string | null;
      if (aid && dec(s.advanceDeduction).gt(0)) {
        const a = await tx.salaryAdvance.findUniqueOrThrow({ where: { id: aid } });
        const rec = dec(a.recovered).plus(dec(s.advanceDeduction));
        await tx.salaryAdvance.update({ where: { id: aid }, data: { recovered: rec, status: rec.gte(dec(a.amount)) ? "REPAID" : "APPROVED" } });
      }
    }
    const v = await postVoucher(tx, user, { date: istDate(now()), kind: "PAYROLL", narration: `Salary ${r.month}`, sourceKey: `payroll:${r.id}`,
      lines: [...[...byDept].map(([dept, amt]) => ({ acc: "EXP_SALARY", dr: amt, dept })), { acc: method, cr: net }, { acc: "STAFF_ADV", cr: adv }, { acc: "ACCRUED", cr: other }] });
    await tx.payrollRun.update({ where: { id: runId }, data: { status: "PAID", paidVoucherId: v.id } });
    await audit(tx, user, { action: "payroll.pay", entity: "PayrollRun", entityId: runId, newValue: { net: net.toString(), method } });
  });
}
// A person sees only their own payslip; salary figures for others need the permission.
export async function payslipFor(user: SessionUser, slipId: string) {
  const s = await prisma.payslip.findUniqueOrThrow({ where: { id: slipId }, include: { run: true } });
  const emp = await prisma.employee.findUniqueOrThrow({ where: { id: s.employeeId } });
  if (!user.permissions.has("staff:salary:view") && emp.userId !== user.id) throw new StaffError("You cannot see this payslip");
  if (emp.userId === user.id && !["APPROVED", "PAID"].includes(s.run.status) && !user.permissions.has("staff:salary:view")) throw new StaffError("Your payslip is not ready yet");
  return { slip: s, employee: emp };
}

// ---------------------------------------------------------------- staff food and accommodation
export async function recordMeal(who: Who, employeeId: string, date: string, meal: string, count = 1) {
  if (!meal.trim() || count < 1) throw new StaffError("Meal and count are required");
  await prisma.staffMeal.upsert({ where: { employeeId_date_meal: { employeeId, date: d(date), meal: meal.trim() } }, create: { employeeId, date: d(date), meal: meal.trim(), count }, update: { count } });
}
export async function assignAccommodation(who: Who, employeeId: string, place: string, fromDate: string) {
  if (!place.trim()) throw new StaffError("Say where they stay");
  await prisma.$transaction(async (tx) => {
    const open = await tx.staffAccommodation.findFirst({ where: { employeeId, toDate: null } });
    if (open) throw new StaffError("They already have a place. Vacate it first.");
    await tx.staffAccommodation.create({ data: { employeeId, place: place.trim(), fromDate: d(fromDate) } });
    await audit(tx, who, { action: "accommodation.assign", entity: "Employee", entityId: employeeId, newValue: { place } });
  });
}
export async function vacateAccommodation(who: Who, employeeId: string, toDate: string) {
  const r = await prisma.staffAccommodation.updateMany({ where: { employeeId, toDate: null }, data: { toDate: d(toDate) } });
  if (!r.count) throw new StaffError("They have no place assigned");
}

// ---------------------------------------------------------------- leaving
const EXIT_ITEMS = ["Uniform and ID card returned", "Keys and equipment returned", "Handover of work done", "Pending advance settled or deducted", "Final salary worked out", "Documents (experience letter) issued"];
export async function startExit(user: SessionUser, employeeId: string) {
  return prisma.$transaction(async (tx) => {
    const emp = await tx.employee.findUniqueOrThrow({ where: { id: employeeId } });
    if (emp.status === "LEFT") throw new StaffError("Already left");
    const adv = await tx.salaryAdvance.findFirst({ where: { employeeId, status: "APPROVED" } });
    const pending = adv ? dec(adv.amount).minus(dec(adv.recovered)) : new Decimal(0);
    const row = await tx.exitChecklist.upsert({ where: { employeeId }, create: { employeeId, items: EXIT_ITEMS.map((text) => ({ text, done: false, note: "" })), pendingDues: pending }, update: { pendingDues: pending } });
    await audit(tx, user, { action: "exit.start", entity: "Employee", entityId: employeeId });
    return row;
  });
}
export async function tickExitItem(user: SessionUser, employeeId: string, idx: number, done: boolean, note = "") {
  await prisma.$transaction(async (tx) => {
    const c = await tx.exitChecklist.findUniqueOrThrow({ where: { employeeId } });
    if (c.completedAt) throw new StaffError("Already completed");
    const items = (c.items as { text: string; done: boolean; note: string }[]).map((x, i) => (i === idx ? { ...x, done, note } : x));
    await tx.exitChecklist.update({ where: { employeeId }, data: { items } });
  });
}
export async function completeExit(user: SessionUser, employeeId: string, o: { lastDay: string; finalPayment: string }) {
  return prisma.$transaction(async (tx) => {
    const c = await tx.exitChecklist.findUniqueOrThrow({ where: { employeeId } });
    const open = (c.items as { text: string; done: boolean }[]).filter((x) => !x.done);
    if (open.length) throw new StaffError(`Finish the checklist first: ${open[0].text}`);
    const fp = new Decimal(o.finalPayment || "NaN").toDecimalPlaces(2); if (!fp.isFinite() || fp.lt(0)) throw new StaffError("Enter the final payment (zero if none)");
    await tx.exitChecklist.update({ where: { employeeId }, data: { finalPayment: fp, completedAt: new Date() } });
    const emp = await tx.employee.update({ where: { id: employeeId }, data: { status: "LEFT" } });
    if (emp.userId) await tx.user.update({ where: { id: emp.userId }, data: { active: false } });
    await audit(tx, user, { action: "exit.complete", entity: "Employee", entityId: employeeId, newValue: { lastDay: o.lastDay, finalPayment: fp.toString() } });
  });
}

// ---------------------------------------------------------------- performance: attendance and task completion
export async function performance(employeeId: string, from: string, to: string) {
  const emp = await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } });
  const days = await prisma.attendanceDay.findMany({ where: { employeeId, date: { gte: d(from), lte: d(to) } } });
  const counted = days.filter((x) => !["WEEKOFF", "LEAVE", "UNPAID_LEAVE"].includes(x.status));
  const present = counted.filter((x) => ["PRESENT", "LATE", "HALF_DAY"].includes(x.status)).length;
  const hk = emp.userId ? await prisma.hkTask.groupBy({ by: ["status"], where: { assigneeId: emp.userId, date: { gte: d(from), lte: d(to) } }, _count: true }) : [];
  const tickets = emp.userId ? await prisma.ticket.groupBy({ by: ["status"], where: { assignedToId: emp.userId, createdAt: { gte: d(from), lte: addDays(d(to), 1) } }, _count: true }) : [];
  const done = (rows: { status: string; _count: number }[], ok: string[]) => ({ total: rows.reduce((a, r) => a + r._count, 0), done: rows.filter((r) => ok.includes(r.status)).reduce((a, r) => a + r._count, 0) });
  return { employee: emp, workingDays: counted.length, present, attendancePct: counted.length ? Math.round((present / counted.length) * 1000) / 10 : null, lateDays: days.filter((x) => x.status === "LATE").length, lateMinutes: days.reduce((a, x) => a + x.lateMinutes, 0), cleaning: done(hk as any, ["DONE", "APPROVED"]), repairs: done(tickets as any, ["FIXED", "CLOSED"]) };
}

// ---------------------------------------------------------------- approval results
export function registerStaffHandlers() {
  registerApprovalHandler("staff.attendance_correction", async (tx, r) => {
    if (r.entityType !== "AttendanceCorrection") return;
    const c = await tx.attendanceCorrection.update({ where: { id: r.entityId! }, data: { status: "APPROVED" } });
    void c; // the day is re-worked out from the approved correction the next time attendance is computed
  });
  registerClosedHandler("staff.attendance_correction", async (tx, r) => { if (r.entityType === "AttendanceCorrection") await tx.attendanceCorrection.update({ where: { id: r.entityId! }, data: { status: "REJECTED" } }); });
  registerApprovalHandler("staff.leave", async (tx, r) => { if (r.entityType === "LeaveRequest") await tx.leaveRequest.update({ where: { id: r.entityId! }, data: { status: "APPROVED" } }); });
  registerClosedHandler("staff.leave", async (tx, r, o) => { if (r.entityType === "LeaveRequest") await tx.leaveRequest.update({ where: { id: r.entityId! }, data: { status: o === "REJECTED" ? "REJECTED" : "CANCELLED" } }); });
  registerApprovalHandler("staff.salary_advance", async (tx, r) => {
    if (r.entityType !== "SalaryAdvance") return;
    const a = await tx.salaryAdvance.findUniqueOrThrow({ where: { id: r.entityId! } });
    const method = ((r.payload as any)?.method as string) === "BANK" ? "BANK" : "CASH";
    const v = await postVoucher(tx, null, { date: istDate(now()), kind: "PAYMENT", narration: "Salary advance paid", sourceKey: `advance:${a.id}`, sourceType: "SalaryAdvance", sourceId: a.id, lines: [{ acc: "STAFF_ADV", dr: dec(a.amount) }, { acc: method, cr: dec(a.amount) }] });
    await tx.salaryAdvance.update({ where: { id: a.id }, data: { status: "APPROVED", voucherId: v.id } });
  });
  registerClosedHandler("staff.salary_advance", async (tx, r) => { if (r.entityType === "SalaryAdvance") await tx.salaryAdvance.update({ where: { id: r.entityId! }, data: { status: "REJECTED" } }); });
  registerApprovalHandler("staff.payroll", async (tx, r) => { if (r.entityType === "PayrollRun") await tx.payrollRun.update({ where: { id: r.entityId! }, data: { status: "APPROVED" } }); });
}
registerStaffHandlers();
export type { Tx };
