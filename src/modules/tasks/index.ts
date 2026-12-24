import { prisma } from "@/core/db";
import { audit } from "@/core/audit";
import { nextNo } from "@/core/numbers";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { d, iso, addDays, todayStr } from "@/core/dates";
import type { SessionUser } from "@/core/auth";
import { systemNotify } from "../messaging";

export class TaskError extends Error {}
type Who = { id: string; name: string };
type Item = { text: string; done?: boolean };
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

export async function saveTemplate(who: Who, t: { id?: string; departmentId: string; title: string; frequency: string; weekday?: number | null; monthDay?: number | null; dueTime: string; items: string[]; photoRequired?: boolean; active?: boolean }) {
  if (!t.title.trim()) throw new TaskError("Give the task a name");
  if (!["DAILY", "WEEKLY", "MONTHLY"].includes(t.frequency)) throw new TaskError("Choose daily, weekly or monthly");
  if (!/^\d{2}:\d{2}$/.test(t.dueTime)) throw new TaskError("Enter the time it is due by");
  if (t.frequency === "WEEKLY" && (t.weekday == null || t.weekday < 0 || t.weekday > 6)) throw new TaskError("Choose the day of the week");
  if (t.frequency === "MONTHLY" && (t.monthDay == null || t.monthDay < 1 || t.monthDay > 28)) throw new TaskError("Choose a day of the month from 1 to 28");
  const items = t.items.map((x) => x.trim()).filter(Boolean).map((text) => ({ text }));
  if (!items.length) throw new TaskError("Add at least one step to the checklist");
  const data = { departmentId: t.departmentId, title: t.title.trim(), frequency: t.frequency, weekday: t.frequency === "WEEKLY" ? t.weekday! : null, monthDay: t.frequency === "MONTHLY" ? t.monthDay! : null, dueTime: t.dueTime, items, photoRequired: !!t.photoRequired, active: t.active ?? true };
  return prisma.$transaction(async (tx) => {
    const row = t.id ? await tx.taskTemplate.update({ where: { id: t.id }, data }) : await tx.taskTemplate.create({ data });
    await audit(tx, who, { action: t.id ? "tasktemplate.update" : "tasktemplate.create", entity: "TaskTemplate", entityId: row.id, newValue: data });
    return row;
  });
}

// The person on duty in that department today: rostered on a shift, with a login, with the fewest tasks so far.
async function pickAssignee(departmentId: string, date: string) {
  const emps = await prisma.employee.findMany({ where: { departmentId, status: "ACTIVE", userId: { not: null } } });
  if (!emps.length) return null;
  const roster = await prisma.rosterEntry.findMany({ where: { date: d(date), employeeId: { in: emps.map((e) => e.id) }, shiftId: { not: null } } });
  const onDuty = emps.filter((e) => roster.some((r) => r.employeeId === e.id));
  if (!onDuty.length) return null;
  const counts = await Promise.all(onDuty.map(async (e) => ({ e, n: await prisma.task.count({ where: { assigneeId: e.userId!, date: d(date) } }) })));
  return counts.sort((a, b) => a.n - b.n)[0].e.userId!;
}

// Make the day's tasks from the templates. Safe to run again: each template makes one task per day.
export async function generateTasks(dateStr = todayStr()) {
  const dow = d(dateStr).getUTCDay(), dom = d(dateStr).getUTCDate(); let made = 0;
  for (const t of await prisma.taskTemplate.findMany({ where: { active: true } })) {
    if (t.frequency === "WEEKLY" && t.weekday !== dow) continue;
    if (t.frequency === "MONTHLY" && t.monthDay !== dom) continue;
    if (await prisma.task.findUnique({ where: { templateId_date: { templateId: t.id, date: d(dateStr) } } })) continue;
    const assigneeId = await pickAssignee(t.departmentId, dateStr);
    const task = await prisma.$transaction(async (tx) => tx.task.create({ data: { number: await nextNo(tx, "seq_task", "TK"), templateId: t.id, departmentId: t.departmentId, title: t.title, date: d(dateStr), dueAt: at(dateStr, t.dueTime), assigneeId, items: (t.items as Item[]).map((i) => ({ text: i.text, done: false })), photoRequired: t.photoRequired, createdById: "system" } }));
    if (assigneeId) await systemNotify(assigneeId, `New task for you: ${task.title}, due ${t.dueTime}.`);
    else await prisma.$transaction((tx) => raiseAlert(tx, { type: "TASK_UNASSIGNED", severity: "LOW", title: `No one is rostered to do "${task.title}" today`, detail: "Plan the roster or give the task to someone.", entityType: "Task", entityId: task.id, dedupeKey: `task-unassigned:${task.id}` }));
    made++;
  }
  return made;
}

export async function addTask(who: Who, t: { title: string; departmentId: string; assigneeId?: string; dueAt: string; items: string[]; photoRequired?: boolean }) {
  if (!t.title.trim()) throw new TaskError("Give the task a name");
  const due = new Date(t.dueAt); if (isNaN(due.getTime())) throw new TaskError("Enter when it is due");
  const items = t.items.map((x) => x.trim()).filter(Boolean).map((text) => ({ text, done: false }));
  if (!items.length) items.push({ text: t.title.trim(), done: false });
  const task = await prisma.$transaction(async (tx) => {
    const row = await tx.task.create({ data: { number: await nextNo(tx, "seq_task", "TK"), departmentId: t.departmentId, title: t.title.trim(), date: d(iso(due)), dueAt: due, assigneeId: t.assigneeId || null, items, photoRequired: !!t.photoRequired, createdById: who.id } });
    await audit(tx, who, { action: "task.create", entity: "Task", entityId: row.id, newValue: { title: row.title, assigneeId: row.assigneeId } });
    return row;
  });
  if (t.assigneeId) await systemNotify(t.assigneeId, `${who.name} gave you a task: ${task.title}.`);
  return task;
}

async function mayWork(user: SessionUser, t: { assigneeId: string | null; departmentId: string }) {
  if (t.assigneeId === user.id || user.permissions.has("tasks:verify")) return true;
  if (t.assigneeId) return false;
  const e = await prisma.employee.findFirst({ where: { userId: user.id } });
  return e?.departmentId === t.departmentId;
}

export async function tickItem(user: SessionUser, taskId: string, index: number, done: boolean) {
  const t = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
  if (t.status !== "OPEN") throw new TaskError("This task is already finished");
  if (!(await mayWork(user, t))) throw new TaskError("This task is not yours");
  const items = t.items as Item[]; if (!items[index]) throw new TaskError("No such step");
  items[index] = { ...items[index], done };
  await prisma.task.update({ where: { id: taskId }, data: { items, assigneeId: t.assigneeId ?? user.id } });
}
export async function addTaskPhoto(user: SessionUser, taskId: string, attachmentId: string) {
  const t = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
  if (!(await mayWork(user, t))) throw new TaskError("This task is not yours");
  await prisma.task.update({ where: { id: taskId }, data: { photoIds: [...(t.photoIds as string[]), attachmentId] } });
}

export async function completeTask(user: SessionUser, taskId: string, note?: string) {
  return prisma.$transaction(async (tx) => {
    const t = await tx.task.findUniqueOrThrow({ where: { id: taskId } });
    if (t.status !== "OPEN") throw new TaskError("This task is already finished");
    if (!(await mayWork(user, t))) throw new TaskError("This task is not yours");
    const left = (t.items as Item[]).filter((i) => !i.done).length;
    if (left) throw new TaskError(`${left} step(s) are not ticked yet`);
    if (t.photoRequired && (t.photoIds as string[]).length === 0) throw new TaskError("This task needs a photo");
    const row = await tx.task.update({ where: { id: taskId }, data: { status: "DONE", completedAt: new Date(), completedById: user.id, note: note?.trim() || null, returnedNote: null } });
    await audit(tx, user, { action: "task.complete", entity: "Task", entityId: taskId, newValue: { late: row.completedAt! > t.dueAt } });
    return row;
  });
}

// A supervisor checks the work. It cannot be the person who did it.
export async function verifyTask(user: SessionUser, taskId: string, ok: boolean, note = "") {
  if (!user.permissions.has("tasks:verify")) throw new TaskError("Only a supervisor can check tasks");
  const t = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
  if (t.status !== "DONE") throw new TaskError("Only finished tasks can be checked");
  if (t.completedById === user.id) throw new TaskError("You cannot check your own work");
  if (!ok && !note.trim()) throw new TaskError("Say what must be done again");
  await prisma.$transaction(async (tx) => {
    await tx.task.update({ where: { id: taskId }, data: ok ? { status: "VERIFIED", verifiedById: user.id, verifiedAt: new Date() } : { status: "OPEN", returnedNote: note.trim(), completedAt: null, completedById: null } });
    await audit(tx, user, { action: ok ? "task.verify" : "task.return", entity: "Task", entityId: taskId, newValue: { note } });
  });
  if (!ok && t.completedById) await systemNotify(t.completedById, `Task "${t.title}" was sent back: ${note.trim()}`);
}

async function seniorsFor(departmentId: string) {
  const users = await prisma.user.findMany({ where: { active: true, roles: { some: { role: { permissions: { some: { permissionKey: "tasks:verify" } } } } } }, include: { employee: true } });
  const same = users.filter((u) => u.employee?.departmentId === departmentId);
  return same.length ? same : users;
}

// Late: first a reminder to the person, then the task goes to a senior person.
export async function runTaskReminders(asOf = new Date()) {
  const remind = await getSetting<number | null>("tasks.remind_after_minutes"), escalate = await getSetting<number | null>("tasks.escalate_after_minutes");
  let reminded = 0, escalated = 0;
  const open = await prisma.task.findMany({ where: { status: "OPEN", dueAt: { lt: asOf } } });
  for (const t of open) {
    const late = (asOf.getTime() - t.dueAt.getTime()) / 60000;
    if (remind != null && late >= remind && !t.remindedAt) {
      if (t.assigneeId) await systemNotify(t.assigneeId, `Reminder: "${t.title}" was due at ${t.dueAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}.`);
      await prisma.task.update({ where: { id: t.id }, data: { remindedAt: asOf } }); reminded++;
    }
    if (escalate != null && late >= escalate && !t.escalatedAt) {
      const seniors = (await seniorsFor(t.departmentId)).filter((u) => u.id !== t.assigneeId);
      for (const s of seniors) await systemNotify(s.id, `Late task: "${t.title}" (${t.number}) is ${Math.round(late)} minutes late.`);
      await prisma.$transaction(async (tx) => {
        await tx.task.update({ where: { id: t.id }, data: { escalatedAt: asOf, escalatedToId: seniors[0]?.id ?? null } });
        await raiseAlert(tx, { type: "TASK_LATE", severity: "MEDIUM", title: `Late task: ${t.title}`, entityType: "Task", entityId: t.id, dedupeKey: `task-late:${t.id}` });
      });
      escalated++;
    }
  }
  return { reminded, escalated };
}

// ---------------------------------------------------------------- shift handover
export async function writeHandover(user: Who, departmentId: string, notes: string) {
  if (!notes.trim()) throw new TaskError("Write what the next shift must know");
  return prisma.handover.create({ data: { departmentId, fromUserId: user.id, fromName: user.name, notes: notes.trim() } });
}
export async function acknowledgeHandover(user: Who, id: string) {
  const h = await prisma.handover.findUniqueOrThrow({ where: { id } });
  if (h.ackAt) throw new TaskError("Already acknowledged");
  if (h.fromUserId === user.id) throw new TaskError("The next shift must acknowledge it, not the person who wrote it");
  await prisma.handover.update({ where: { id }, data: { ackById: user.id, ackByName: user.name, ackAt: new Date() } });
}
export const openHandovers = (departmentId?: string) => prisma.handover.findMany({ where: { ackAt: null, ...(departmentId ? { departmentId } : {}) }, orderBy: { createdAt: "asc" } });

// ---------------------------------------------------------------- scores and reports
// A department's score: of the tasks that were due in the period, the share finished on time. (Proposed formula.)
export async function departmentScores(from: string, to: string, asOf = new Date()) {
  const tasks = await prisma.task.findMany({ where: { date: { gte: d(from), lte: d(to) } } });
  const depts = await prisma.department.findMany({ orderBy: { name: "asc" } });
  return depts.map((dp) => {
    const own = tasks.filter((t) => t.departmentId === dp.id && (t.status !== "OPEN" || t.dueAt <= asOf));
    const onTime = own.filter((t) => t.status !== "OPEN" && t.completedAt && t.completedAt <= t.dueAt).length;
    const late = own.filter((t) => t.status !== "OPEN" && t.completedAt && t.completedAt > t.dueAt).length;
    const missed = own.filter((t) => t.status === "OPEN").length;
    return { department: dp, due: own.length, onTime, late, missed, verified: own.filter((t) => t.status === "VERIFIED").length, scorePct: own.length ? Math.round((onTime / own.length) * 1000) / 10 : null };
  }).filter((r) => r.due > 0);
}
export async function employeeReport(userId: string, from: string, to: string, asOf = new Date()) {
  const tasks = await prisma.task.findMany({ where: { date: { gte: d(from), lte: d(to) }, OR: [{ assigneeId: userId }, { completedById: userId }] } });
  const mine = tasks.filter((t) => t.status !== "OPEN" || t.dueAt <= asOf);
  const done = mine.filter((t) => t.completedById === userId);
  return { assigned: mine.length, done: done.length, onTime: done.filter((t) => t.completedAt! <= t.dueAt).length, late: done.filter((t) => t.completedAt! > t.dueAt).length, notDone: mine.filter((t) => t.status === "OPEN").length, verified: done.filter((t) => t.status === "VERIFIED").length };
}
export { addDays };
