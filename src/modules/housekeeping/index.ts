import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { raiseAlert } from "@/core/alerts";
import { d, iso, todayStr } from "@/core/dates";
import { createTicket } from "../maintenance";

export class HkError extends Error {}
type Who = { id: string; name: string };

export const ROOM_CHECKLIST = [
  { text: "Strip and replace bed linen", photoRequired: false },
  { text: "Clean and disinfect bathroom", photoRequired: true },
  { text: "Dust and wipe all surfaces", photoRequired: false },
  { text: "Vacuum / mop floor", photoRequired: false },
  { text: "Restock amenities and water", photoRequired: false },
  { text: "Check AC, TV and lights work", photoRequired: false },
  { text: "Final photo of the made-up room", photoRequired: true },
];
export const AREA_CHECKLIST = [
  { text: "Sweep and mop", photoRequired: false },
  { text: "Wipe surfaces and railings", photoRequired: false },
  { text: "Empty bins", photoRequired: false },
  { text: "Photo of the finished area", photoRequired: true },
];

export async function ensureTemplates(db: Tx | typeof prisma = prisma) {
  await db.checklistTemplate.upsert({ where: { key: "hk_room" }, create: { key: "hk_room", name: "Room cleaning", items: ROOM_CHECKLIST }, update: {} });
  await db.checklistTemplate.upsert({ where: { key: "hk_area" }, create: { key: "hk_area", name: "Public area cleaning", items: AREA_CHECKLIST }, update: {} });
}

// Today's list: occupied rooms get a stay-clean, every active public area gets its daily clean.
// (Checkout cleans are created by the checkout itself.)
export async function generateDailyTasks(who: Who, dateStr = todayStr()) {
  const date = d(dateStr);
  let created = 0;
  await prisma.$transaction(async (tx) => {
    const occupied = await tx.bookingRoom.findMany({ where: { active: true, booking: { status: "CHECKED_IN" } }, select: { roomId: true } });
    for (const o of occupied) {
      if (!(await tx.hkTask.findFirst({ where: { roomId: o.roomId, date, type: { in: ["STAY_CLEAN", "CHECKOUT_CLEAN"] } } }))) { await tx.hkTask.create({ data: { type: "STAY_CLEAN", roomId: o.roomId, date } }); created++; }
    }
    for (const a of await tx.publicArea.findMany({ where: { active: true } })) {
      if (!(await tx.hkTask.findFirst({ where: { type: "PUBLIC_AREA", area: a.name, date } }))) { await tx.hkTask.create({ data: { type: "PUBLIC_AREA", area: a.name, date } }); created++; }
    }
    await audit(tx, who, { action: "hk.generate_tasks", entity: "HkTask", entityId: dateStr, newValue: { created } });
  });
  return created;
}

export async function assignTask(who: Who, taskId: string, assigneeId: string) {
  await prisma.$transaction(async (tx) => {
    const t = await tx.hkTask.findUniqueOrThrow({ where: { id: taskId } });
    if (t.status === "APPROVED" || t.status === "DONE") throw new HkError("This task is already finished");
    await tx.hkTask.update({ where: { id: taskId }, data: { assigneeId, assignedAt: new Date(), status: t.status === "PENDING" ? "ASSIGNED" : t.status } });
    await audit(tx, who, { action: "hk.assign", entity: "HkTask", entityId: taskId, newValue: { assigneeId } });
  });
}

export async function startTask(who: Who, taskId: string) {
  await ensureTemplates();
  await prisma.$transaction(async (tx) => {
    const t = await tx.hkTask.findUniqueOrThrow({ where: { id: taskId } });
    if (t.assigneeId !== who.id) throw new HkError("This task is assigned to someone else");
    if (t.status !== "ASSIGNED") throw new HkError("This task cannot be started now");
    const tpl = await tx.checklistTemplate.findUniqueOrThrow({ where: { key: t.roomId ? "hk_room" : "hk_area" } });
    const items = tpl.items as { text: string }[];
    const run = t.checklistRunId ? null : await tx.checklistRun.create({ data: { templateId: tpl.id, subjectType: "HkTask", subjectId: t.id, userId: who.id, answers: items.map((_, idx) => ({ idx, done: false })) } });
    await tx.hkTask.update({ where: { id: taskId }, data: { status: "IN_PROGRESS", startedAt: new Date(), checklistRunId: run?.id ?? t.checklistRunId } });
    if (t.roomId && t.type === "CHECKOUT_CLEAN") await tx.room.update({ where: { id: t.roomId }, data: { hkStatus: "CLEANING" } });
    await audit(tx, who, { action: "hk.start", entity: "HkTask", entityId: taskId });
  });
}

export async function tickChecklist(who: Who, taskId: string, idx: number, done: boolean) {
  await prisma.$transaction(async (tx) => {
    const t = await tx.hkTask.findUniqueOrThrow({ where: { id: taskId } });
    if (t.assigneeId !== who.id || t.status !== "IN_PROGRESS" || !t.checklistRunId) throw new HkError("Start the task first");
    const run = await tx.checklistRun.findUniqueOrThrow({ where: { id: t.checklistRunId } });
    const answers = (run.answers as { idx: number; done: boolean; attachmentId?: string }[]).map((a) => (a.idx === idx ? { ...a, done } : a));
    await tx.checklistRun.update({ where: { id: run.id }, data: { answers } });
  });
}

export async function attachChecklistPhoto(taskId: string, idx: number, attachmentId: string) {
  const t = await prisma.hkTask.findUniqueOrThrow({ where: { id: taskId } });
  if (!t.checklistRunId) throw new HkError("Start the task first");
  const run = await prisma.checklistRun.findUniqueOrThrow({ where: { id: t.checklistRunId } });
  const answers = (run.answers as { idx: number; done: boolean; attachmentId?: string }[]).map((a) => (a.idx === idx ? { ...a, attachmentId } : a));
  await prisma.checklistRun.update({ where: { id: run.id }, data: { answers } });
}

export async function completeTask(who: Who, taskId: string) {
  await prisma.$transaction(async (tx) => {
    const t = await tx.hkTask.findUniqueOrThrow({ where: { id: taskId } });
    if (t.assigneeId !== who.id || t.status !== "IN_PROGRESS" || !t.checklistRunId) throw new HkError("This task is not in progress with you");
    const run = await tx.checklistRun.findUniqueOrThrow({ where: { id: t.checklistRunId }, include: { template: true } });
    const items = run.template.items as { text: string; photoRequired: boolean }[];
    const answers = run.answers as { idx: number; done: boolean; attachmentId?: string }[];
    for (const it of items.map((x, i) => ({ ...x, i }))) {
      const a = answers.find((x) => x.idx === it.i);
      if (!a?.done) throw new HkError(`Tick every step first (missing: ${it.text})`);
      if (it.photoRequired && !a.attachmentId) throw new HkError(`A photo is required for: ${it.text}`);
    }
    await tx.checklistRun.update({ where: { id: run.id }, data: { completedAt: new Date() } });
    await tx.hkTask.update({ where: { id: taskId }, data: { status: "DONE", doneAt: new Date() } });
    if (t.roomId && t.type === "CHECKOUT_CLEAN") await tx.room.update({ where: { id: t.roomId }, data: { hkStatus: "INSPECTION" } });
    await audit(tx, who, { action: "hk.complete", entity: "HkTask", entityId: taskId });
  });
}

// Only after the supervisor approves does the front desk see the room as ready.
export async function inspectTask(who: Who, taskId: string, approve: boolean, note?: string) {
  await prisma.$transaction(async (tx) => {
    const t = await tx.hkTask.findUniqueOrThrow({ where: { id: taskId } });
    if (t.status !== "DONE") throw new HkError("This task is not waiting for inspection");
    if (t.assigneeId === who.id) throw new HkError("You cannot inspect your own work");
    if (!approve && !note?.trim()) throw new HkError("Say what needs to be redone");
    if (approve) {
      await tx.hkTask.update({ where: { id: taskId }, data: { status: "APPROVED", inspectedById: who.id, inspectedAt: new Date(), inspectionNote: note } });
      if (t.roomId && t.type === "CHECKOUT_CLEAN") await tx.room.update({ where: { id: t.roomId }, data: { hkStatus: "READY" } });
    } else {
      await tx.hkTask.update({ where: { id: taskId }, data: { status: "IN_PROGRESS", inspectionNote: note, inspectedById: who.id, inspectedAt: new Date() } });
      if (t.roomId && t.type === "CHECKOUT_CLEAN") await tx.room.update({ where: { id: t.roomId }, data: { hkStatus: "CLEANING" } });
    }
    await audit(tx, who, { action: approve ? "hk.approve" : "hk.reject", entity: "HkTask", entityId: taskId, reason: note });
  });
}

// ------------------------------------------------ blind occupancy count (compared with the front desk by the system)
export async function countSheet() {
  return (await prisma.room.findMany({ where: { active: true }, orderBy: { number: "asc" }, select: { id: true, number: true, floor: true } }));
}

export async function submitOccupancyCount(who: Who, dateStr: string, session: number, entries: { roomId: string; occupied: boolean }[]) {
  const date = d(dateStr);
  const rooms = await prisma.room.findMany({ where: { active: true }, select: { id: true } });
  const given = new Set(entries.map((e) => e.roomId));
  if (rooms.some((r) => !given.has(r.id))) throw new HkError("Mark every room, occupied or not");
  return prisma.$transaction(async (tx) => {
    if (await tx.hkOccupancyCount.findFirst({ where: { date, session } })) throw new HkError("This count has already been submitted");
    for (const e of entries) await tx.hkOccupancyCount.create({ data: { date, session, roomId: e.roomId, occupied: e.occupied, countedById: who.id } });
    await audit(tx, who, { action: "hk.occupancy_count", entity: "HkOccupancyCount", entityId: `${dateStr}#${session}`, newValue: { occupied: entries.filter((e) => e.occupied).length, rooms: entries.length } });
    return compareOccupancy(tx, dateStr, session);
  });
}

export async function frontDeskOccupied(db: Tx | typeof prisma): Promise<Set<string>> {
  const rows = await db.bookingRoom.findMany({ where: { active: true, booking: { status: "CHECKED_IN" } }, select: { roomId: true } });
  return new Set(rows.map((r) => r.roomId));
}

export async function compareOccupancy(tx: Tx, dateStr: string, session: number) {
  const hk = await tx.hkOccupancyCount.findMany({ where: { date: d(dateStr), session } });
  const fo = await frontDeskOccupied(tx);
  const rooms = await tx.room.findMany({ where: { id: { in: hk.map((h) => h.roomId) } } });
  const num = Object.fromEntries(rooms.map((r) => [r.id, r.number]));
  const mismatches: { room: string; kind: "USED_NOT_RECORDED" | "RECORDED_NOT_USED" }[] = [];
  for (const h of hk) {
    const f = fo.has(h.roomId);
    if (h.occupied && !f) mismatches.push({ room: num[h.roomId], kind: "USED_NOT_RECORDED" });
    if (!h.occupied && f) mismatches.push({ room: num[h.roomId], kind: "RECORDED_NOT_USED" });
  }
  for (const m of mismatches) {
    await raiseAlert(tx, m.kind === "USED_NOT_RECORDED"
      ? { type: "HK_MISMATCH", severity: "HIGH", title: `Room ${m.room}: housekeeping found it occupied, but the front desk has no stay recorded`, detail: "A room may be in use without a bill.", entityType: "Room", entityId: m.room, dedupeKey: `hk:${dateStr}:${session}:${m.room}` }
      : { type: "HK_MISMATCH", severity: "MEDIUM", title: `Room ${m.room}: the front desk shows a guest, but housekeeping found it empty`, detail: "Possible early departure not checked out, or a wrong room.", entityType: "Room", entityId: m.room, dedupeKey: `hk:${dateStr}:${session}:${m.room}` });
  }
  return mismatches;
}

// ------------------------------------------------ linen
export async function moveLinen(who: Who, linenItemId: string, kind: "SENT" | "RETURNED" | "DAMAGED" | "MISSING", qty: number, note?: string) {
  if (!Number.isInteger(qty) || qty <= 0) throw new HkError("Quantity must be a whole number above zero");
  await prisma.$transaction(async (tx) => {
    if (kind !== "SENT" && (await linenOutstanding(tx, linenItemId)) < qty) throw new HkError("That is more than is out at the laundry");
    await tx.linenMovement.create({ data: { linenItemId, kind, qty, note, byId: who.id } });
    await audit(tx, who, { action: "linen." + kind.toLowerCase(), entity: "LinenItem", entityId: linenItemId, newValue: { qty, note } });
  });
}
export async function linenOutstanding(db: Tx | typeof prisma, linenItemId: string) {
  const rows = await db.linenMovement.groupBy({ by: ["kind"], where: { linenItemId }, _sum: { qty: true } });
  const g = (k: string) => rows.find((r) => r.kind === k)?._sum.qty ?? 0;
  return g("SENT") - g("RETURNED") - g("DAMAGED") - g("MISSING");
}

// ------------------------------------------------ report a fault with a photo -> maintenance ticket
export async function reportFault(who: Who, i: { title: string; description?: string; roomId?: string; location?: string; offSale?: boolean }) {
  return createTicket(who, { ...i, priority: "MEDIUM" });
}

export const taskLabel = (t: { type: string; room?: { number: string } | null; area?: string | null }) => (t.room ? `Room ${t.room.number}` : t.area ?? "Area");
export const todayIso = () => iso(d(todayStr()));
