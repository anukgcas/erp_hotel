import { prisma } from "@/core/db";
import { audit } from "@/core/audit";
import { nextNo } from "@/core/numbers";
import type { SessionUser } from "@/core/auth";

export class MsgError extends Error {}
type Who = { id: string; name: string };

// ---------------------------------------------------------------- conversations
async function ensureMember(convId: string, userId: string) {
  await prisma.convMember.upsert({ where: { convId_userId: { convId, userId } }, create: { convId, userId }, update: {} });
}

// One channel per department; its members are the department's staff who have a login.
export async function syncDepartmentChannels() {
  for (const dept of await prisma.department.findMany()) {
    const conv = await prisma.conversation.upsert({ where: { departmentId: dept.id }, create: { kind: "CHANNEL", name: dept.name, departmentId: dept.id }, update: {} });
    for (const e of await prisma.employee.findMany({ where: { departmentId: dept.id, status: "ACTIVE", userId: { not: null } } })) await ensureMember(conv.id, e.userId!);
  }
}

export async function openDirect(user: Who, otherUserId: string) {
  if (otherUserId === user.id) throw new MsgError("Choose someone else");
  const other = await prisma.user.findFirst({ where: { id: otherUserId, active: true } }); if (!other) throw new MsgError("No such person");
  const key = [user.id, otherUserId].sort().join(":");
  const conv = await prisma.conversation.upsert({ where: { directKey: key }, create: { kind: "DIRECT", directKey: key }, update: {} });
  await ensureMember(conv.id, user.id); await ensureMember(conv.id, otherUserId);
  return conv;
}

// A conversation attached to a task: the person doing it, the person who set it, and anyone who checks tasks.
export async function taskConversation(user: SessionUser, taskId: string) {
  const t = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
  const conv = await prisma.conversation.upsert({ where: { taskId }, create: { kind: "TASK", name: `${t.number} ${t.title}`, taskId }, update: {} });
  for (const uid of [t.assigneeId, t.createdById, t.escalatedToId, user.id]) if (uid && uid !== "system") await ensureMember(conv.id, uid);
  return conv;
}

async function requireMember(userId: string, convId: string) {
  const m = await prisma.convMember.findUnique({ where: { convId_userId: { convId, userId } } });
  if (!m) throw new MsgError("You are not part of this conversation");
  return m;
}

export async function postMessage(user: Who, convId: string, body: string, attachmentId?: string) {
  await requireMember(user.id, convId);
  if (!body.trim() && !attachmentId) throw new MsgError("Write a message or attach a file");
  const m = await prisma.message.create({ data: { convId, senderId: user.id, senderName: user.name, body: body.trim(), attachmentId: attachmentId ?? null } });
  await prisma.convMember.updateMany({ where: { convId, userId: user.id }, data: { lastReadAt: new Date() } });
  return m;
}

export async function messagesIn(user: Who, convId: string, limit = 100) {
  await requireMember(user.id, convId);
  const rows = await prisma.message.findMany({ where: { convId }, orderBy: { createdAt: "desc" }, take: limit });
  await prisma.convMember.updateMany({ where: { convId, userId: user.id }, data: { lastReadAt: new Date() } });
  return rows.reverse();
}

export async function conversationsFor(userId: string) {
  const members = await prisma.convMember.findMany({ where: { userId }, include: { conv: { include: { members: true, messages: { orderBy: { createdAt: "desc" }, take: 1 } } } } });
  const names = new Map((await prisma.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const out = [];
  for (const m of members) {
    const c = m.conv; const last = c.messages[0] ?? null;
    const unread = await prisma.message.count({ where: { convId: c.id, createdAt: { gt: m.lastReadAt }, senderId: { not: userId } } });
    const title = c.kind === "DIRECT" ? c.directKey?.startsWith("system:") ? "Notices from the system" : names.get(c.members.find((x) => x.userId !== userId)?.userId ?? "") ?? "Chat" : c.name ?? "Chat";
    out.push({ conv: c, title, last, unread });
  }
  return out.sort((a, b) => (b.last?.createdAt.getTime() ?? 0) - (a.last?.createdAt.getTime() ?? 0));
}
export async function unreadTotal(userId: string) { return (await conversationsFor(userId)).reduce((a, c) => a + c.unread, 0); }

// Past messages, only from conversations the person belongs to.
export async function searchMessages(user: Who, q: string) {
  if (q.trim().length < 2) return [];
  const mine = (await prisma.convMember.findMany({ where: { userId: user.id }, select: { convId: true } })).map((m) => m.convId);
  return prisma.message.findMany({ where: { convId: { in: mine }, body: { contains: q.trim(), mode: "insensitive" } }, include: { conv: true }, orderBy: { createdAt: "desc" }, take: 50 });
}

// Notice from the system (late task, document expiring...). It lands in the person's own "Notices" chat.
export async function systemNotify(userId: string, text: string) {
  const conv = await prisma.conversation.upsert({ where: { directKey: `system:${userId}` }, create: { kind: "DIRECT", directKey: `system:${userId}` }, update: {} });
  await ensureMember(conv.id, userId);
  await prisma.message.create({ data: { convId: conv.id, senderId: "system", senderName: "System", body: text } });
}

// ---------------------------------------------------------------- announcements
async function recipients(departmentId: string | null) {
  if (!departmentId) return prisma.user.findMany({ where: { active: true }, select: { id: true, name: true } });
  const emps = await prisma.employee.findMany({ where: { departmentId, status: "ACTIVE", userId: { not: null } }, select: { userId: true } });
  return prisma.user.findMany({ where: { active: true, id: { in: emps.map((e) => e.userId!) } }, select: { id: true, name: true } });
}
export async function announce(user: Who, a: { title: string; body: string; departmentId?: string | null }) {
  if (!a.title.trim() || !a.body.trim()) throw new MsgError("Write a title and the announcement");
  return prisma.$transaction(async (tx) => {
    const x = await tx.announcement.create({ data: { title: a.title.trim(), body: a.body.trim(), departmentId: a.departmentId || null, createdById: user.id, createdByName: user.name } });
    await audit(tx, user, { action: "announcement.create", entity: "Announcement", entityId: x.id, newValue: { title: x.title, departmentId: x.departmentId } });
    return x;
  });
}
export async function acknowledge(user: Who, announcementId: string) {
  const a = await prisma.announcement.findUniqueOrThrow({ where: { id: announcementId } });
  if (!(await recipients(a.departmentId)).some((r) => r.id === user.id)) throw new MsgError("This announcement is not for you");
  await prisma.announcementAck.upsert({ where: { announcementId_userId: { announcementId, userId: user.id } }, create: { announcementId, userId: user.id, userName: user.name }, update: {} });
}
export async function announcementStatus(announcementId: string) {
  const a = await prisma.announcement.findUniqueOrThrow({ where: { id: announcementId }, include: { acks: true } });
  const to = await recipients(a.departmentId); const done = new Set(a.acks.map((x) => x.userId));
  return { announcement: a, acknowledged: a.acks, waiting: to.filter((u) => !done.has(u.id)) };
}
export async function announcementsFor(user: Who) {
  const emp = await prisma.employee.findFirst({ where: { userId: user.id } });
  const list = await prisma.announcement.findMany({ where: { OR: [{ departmentId: null }, ...(emp?.departmentId ? [{ departmentId: emp.departmentId }] : [])] }, include: { acks: true }, orderBy: { createdAt: "desc" }, take: 30 });
  return list.map((a) => ({ announcement: a, acknowledged: a.acks.some((x) => x.userId === user.id) }));
}
export async function unacknowledgedCount(user: Who) { return (await announcementsFor(user)).filter((a) => !a.acknowledged).length; }

// ---------------------------------------------------------------- complaints, requests, incidents
export async function openCase(user: Who, c: { kind: string; title: string; description: string; guestId?: string; roomId?: string; departmentId?: string; taskId?: string }) {
  if (!["COMPLAINT", "REQUEST", "DAMAGE", "GUEST_DISPUTE", "OTHER"].includes(c.kind)) throw new MsgError("Choose what kind it is");
  if (!c.title.trim() || !c.description.trim()) throw new MsgError("Give a short title and describe what happened");
  return prisma.$transaction(async (tx) => {
    const row = await tx.case.create({ data: { number: await nextNo(tx, "seq_case", "CS"), kind: c.kind, title: c.title.trim(), description: c.description.trim(), guestId: c.guestId || null, roomId: c.roomId || null, departmentId: c.departmentId || null, taskId: c.taskId || null, openedById: user.id, openedByName: user.name } });
    await audit(tx, user, { action: "case.open", entity: "Case", entityId: row.id, newValue: { kind: c.kind, title: c.title } });
    return row;
  });
}
export async function addCaseNote(user: Who, caseId: string, text: string) {
  if (!text.trim()) throw new MsgError("Write the note");
  const c = await prisma.case.findUniqueOrThrow({ where: { id: caseId } });
  if (c.status === "RESOLVED") throw new MsgError("This is closed. Open a new one if it came back");
  return prisma.caseNote.create({ data: { caseId, userId: user.id, userName: user.name, text: text.trim() } });
}
export async function assignCase(user: Who, caseId: string, assigneeId: string) {
  await prisma.$transaction(async (tx) => {
    await tx.case.update({ where: { id: caseId }, data: { assigneeId, status: "IN_PROGRESS" } });
    await audit(tx, user, { action: "case.assign", entity: "Case", entityId: caseId, newValue: { assigneeId } });
  });
  await systemNotify(assigneeId, "A complaint or incident was given to you. Open Cases to see it.");
}
export async function resolveCase(user: Who, caseId: string, resolution: string) {
  if (!resolution.trim()) throw new MsgError("Write what was done");
  await prisma.$transaction(async (tx) => {
    await tx.caseNote.create({ data: { caseId, userId: user.id, userName: user.name, text: `Resolved: ${resolution.trim()}` } });
    await tx.case.update({ where: { id: caseId }, data: { status: "RESOLVED", resolvedAt: new Date() } });
    await audit(tx, user, { action: "case.resolve", entity: "Case", entityId: caseId, newValue: { resolution } });
  });
}
