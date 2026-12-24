import Decimal from "decimal.js";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { nextNo } from "@/core/numbers";
import { addDays, d, iso, todayStr } from "@/core/dates";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { requestApproval, registerApprovalHandler } from "@/core/approvals";
import type { SessionUser } from "@/core/auth";
import { markAvailabilityChanged } from "../ota";

export class MaintError extends Error {}
type Who = { id: string; name: string };

export async function createTicket(who: Who, i: { title: string; description?: string; location?: string; roomId?: string; priority?: "LOW" | "MEDIUM" | "HIGH" | "URGENT"; offSale?: boolean; equipmentId?: string; departmentId?: string; targetAt?: string }) {
  if (!i.title.trim()) throw new MaintError("Describe the fault");
  if (!i.roomId && !i.location?.trim()) throw new MaintError("Say where the fault is (a room or a location)");
  return prisma.$transaction(async (tx) => {
    const t = await tx.ticket.create({ data: { number: await nextNo(tx, "seq_ticket", "TK"), title: i.title.trim(), description: i.description, location: i.location, roomId: i.roomId || null, priority: i.priority ?? "MEDIUM", reportedById: who.id, offSale: false, equipmentId: i.equipmentId || null, departmentId: i.departmentId || (await tx.employee.findFirst({ where: { userId: who.id }, select: { departmentId: true } }))?.departmentId || null, targetAt: i.targetAt ? new Date(i.targetAt) : null } });
    await audit(tx, who, { action: "ticket.create", entity: "Ticket", entityId: t.id, newValue: { number: t.number, title: t.title, room: i.roomId } });
    if (i.offSale && i.roomId) await takeRoomOffSale(tx, who, t.id, i.roomId);
    return t;
  });
}

// A room under repair cannot be booked. The hold uses the same database rule as bookings, so a clash is impossible.
async function takeRoomOffSale(tx: Tx, who: Who, ticketId: string, roomId: string) {
  const from = d(todayStr());
  const horizon = addDays(from, 365);
  const covering = await tx.roomHold.findFirst({ where: { roomId, active: true, startDate: { lte: from }, endDate: { gt: from } } });
  if (covering) throw new MaintError("The room is occupied or booked today. Move the guest first, then take it off sale.");
  const next = await tx.roomHold.findFirst({ where: { roomId, active: true, startDate: { gt: from } }, orderBy: { startDate: "asc" } });
  const end = next ? next.startDate : horizon;
  await tx.roomHold.create({ data: { roomId, startDate: from, endDate: end, kind: "REPAIR", ticketId } });
  await tx.ticket.update({ where: { id: ticketId }, data: { offSale: true } });
  const room = await tx.room.findUniqueOrThrow({ where: { id: roomId } });
  await audit(tx, who, { action: "ticket.room_off_sale", entity: "Ticket", entityId: ticketId, newValue: { room: room.number, until: end.toISOString().slice(0, 10) } });
  await markAvailabilityChanged(tx, [room.typeId], from, end);
}

async function releaseRoom(tx: Tx, who: Who, ticketId: string) {
  const holds = await tx.roomHold.findMany({ where: { ticketId, active: true }, include: { room: true } });
  for (const h of holds) {
    await tx.roomHold.update({ where: { id: h.id }, data: { active: false } });
    await markAvailabilityChanged(tx, [h.room.typeId], h.startDate, h.endDate);
  }
  if (holds.length) await audit(tx, who, { action: "ticket.room_back_on_sale", entity: "Ticket", entityId: ticketId });
}

export async function assignTicket(who: Who, ticketId: string, techId: string, targetAt?: string) {
  await prisma.$transaction(async (tx) => {
    const t = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    if (t.status === "CLOSED") throw new MaintError("This ticket is closed");
    await tx.ticket.update({ where: { id: ticketId }, data: { assignedToId: techId, targetAt: targetAt ? new Date(targetAt) : t.targetAt, status: t.status === "OPEN" ? "ASSIGNED" : t.status } });
    await audit(tx, who, { action: "ticket.assign", entity: "Ticket", entityId: ticketId, newValue: { techId, targetAt } });
  });
}

export async function startWork(who: Who, ticketId: string) {
  await prisma.$transaction(async (tx) => {
    const t = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    if (t.assignedToId !== who.id) throw new MaintError("Only the assigned technician can start this job");
    if (t.status !== "ASSIGNED") throw new MaintError("This ticket is not waiting to be started");
    await tx.ticket.update({ where: { id: ticketId }, data: { status: "IN_PROGRESS" } });
    await audit(tx, who, { action: "ticket.start", entity: "Ticket", entityId: ticketId });
  });
}

// Work done, parts and cost. Spending at or above the admin's limit waits for approval before the ticket counts as fixed.
export async function recordWork(user: SessionUser, ticketId: string, w: { workDone: string; partsUsed?: string; cost?: string }) {
  if (!w.workDone.trim()) throw new MaintError("Describe the work done");
  const cost = w.cost && w.cost.trim() ? new Decimal(w.cost) : null;
  if (cost && (!cost.isFinite() || cost.lt(0))) throw new MaintError("Cost must be zero or more");
  const limit = await getSetting<number | null>("maintenance.spend_limit");
  return prisma.$transaction(async (tx) => {
    const t = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    if (t.assignedToId !== user.id && !user.permissions.has("maint:manage")) throw new MaintError("Only the assigned technician can record work");
    if (t.status !== "IN_PROGRESS" && t.status !== "ASSIGNED") throw new MaintError("This ticket is not being worked on");
    await tx.ticket.update({ where: { id: ticketId }, data: { workDone: w.workDone.trim(), partsUsed: w.partsUsed, cost } });
    if (cost && limit !== null && limit !== undefined && cost.gte(limit)) {
      await requestApproval(user, { actionType: "maintenance.spend", reason: `${t.number}: ${w.workDone.trim()}`, amount: cost, entityType: "Ticket", entityId: ticketId }, tx);
      await audit(tx, user, { action: "ticket.spend_approval_requested", entity: "Ticket", entityId: ticketId, newValue: { cost: cost.toString() } });
      return "PENDING_APPROVAL" as const;
    }
    await markFixed(tx, user, ticketId);
    return "FIXED" as const;
  });
}

async function markFixed(tx: Tx, who: Who | null, ticketId: string) {
  await tx.ticket.update({ where: { id: ticketId }, data: { status: "FIXED", fixedAt: new Date() } });
  await audit(tx, who, { action: "ticket.fixed", entity: "Ticket", entityId: ticketId });
}

// The person who reported the fault confirms it is fixed. (Maintenance in-charge may close with a stated reason.)
export async function confirmFix(user: SessionUser, ticketId: string, o: { accept: boolean; note?: string }) {
  await prisma.$transaction(async (tx) => {
    const t = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    if (t.status !== "FIXED") throw new MaintError("This ticket is not waiting for confirmation");
    const isReporter = t.reportedById === user.id;
    if (!isReporter && !(user.permissions.has("maint:manage") && o.note?.trim())) throw new MaintError("Only the person who reported the fault can confirm it (a maintenance in-charge must give a reason)");
    if (!o.accept) {
      await tx.ticket.update({ where: { id: ticketId }, data: { status: "IN_PROGRESS", fixedAt: null } });
      await audit(tx, user, { action: "ticket.reopen", entity: "Ticket", entityId: ticketId, reason: o.note });
      return;
    }
    await tx.ticket.update({ where: { id: ticketId }, data: { status: "CLOSED", closedAt: new Date() } });
    await releaseRoom(tx, user, ticketId);
    await audit(tx, user, { action: "ticket.close", entity: "Ticket", entityId: ticketId, reason: isReporter ? undefined : o.note });
  });
}

export function registerMaintenanceHandlers() {
  registerApprovalHandler("maintenance.spend", async (tx, r) => {
    if (r.entityType !== "Ticket") return;
    await markFixed(tx, null, r.entityId!);
  });
}
registerMaintenanceHandlers();

// =====================================================================================
// Equipment, planned servicing, contracts, escalation, repeat faults, cost
// =====================================================================================
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());

export async function saveEquipment(who: Who, e: { id?: string; code: string; name: string; location?: string; roomId?: string; departmentId?: string; purchaseDate?: string; cost?: string; warrantyUntil?: string; supplier?: string; active?: boolean }) {
  if (!e.code.trim() || !e.name.trim()) throw new MaintError("Equipment code and name are required");
  return prisma.$transaction(async (tx) => {
    const data = { code: e.code.trim(), name: e.name.trim(), location: e.location || null, roomId: e.roomId || null, departmentId: e.departmentId || null, purchaseDate: e.purchaseDate ? d(e.purchaseDate) : null, cost: e.cost ? new Decimal(e.cost) : null, warrantyUntil: e.warrantyUntil ? d(e.warrantyUntil) : null, supplier: e.supplier || null, active: e.active ?? true };
    const ex = e.id ? await tx.equipment.findUnique({ where: { id: e.id } }) : await tx.equipment.findUnique({ where: { code: data.code } });
    const row = ex ? await tx.equipment.update({ where: { id: ex.id }, data }) : await tx.equipment.create({ data });
    await audit(tx, who, { action: ex ? "equipment.update" : "equipment.create", entity: "Equipment", entityId: row.id, newValue: { code: data.code, name: data.name } });
    return row;
  });
}

export async function equipmentHistory(equipmentId: string) {
  const [eq, tickets] = await Promise.all([
    prisma.equipment.findUniqueOrThrow({ where: { id: equipmentId }, include: { amcs: { orderBy: { endDate: "desc" } }, schedules: true } }),
    prisma.ticket.findMany({ where: { equipmentId }, orderBy: { createdAt: "desc" } }),
  ]);
  const spent = tickets.reduce((a, t) => a.plus(dec(t.cost)), new Decimal(0));
  const today = d(todayStr());
  return { equipment: eq, tickets, spent, underWarranty: !!eq.warrantyUntil && eq.warrantyUntil >= today };
}

export async function addSchedule(who: Who, s: { equipmentId: string; title: string; everyDays: number; firstDue: string; leadDays?: number }) {
  if (!s.title.trim()) throw new MaintError("Say what the service is");
  if (!Number.isInteger(s.everyDays) || s.everyDays < 1) throw new MaintError("Repeat every whole number of days");
  return prisma.$transaction(async (tx) => {
    await tx.equipment.findUniqueOrThrow({ where: { id: s.equipmentId } });
    const row = await tx.serviceSchedule.create({ data: { equipmentId: s.equipmentId, title: s.title.trim(), everyDays: s.everyDays, nextDue: d(s.firstDue), leadDays: s.leadDays ?? 0 } });
    await audit(tx, who, { action: "schedule.create", entity: "ServiceSchedule", entityId: row.id, newValue: { title: s.title, everyDays: s.everyDays } });
    return row;
  });
}

// Makes the repair jobs that are due (or due within the lead days). Running it again the same day makes nothing new.
export async function runSchedules(asOf = todayStr()) {
  const today = d(asOf); let made = 0;
  const due = await prisma.serviceSchedule.findMany({ where: { active: true }, include: { equipment: true } });
  for (const s of due) {
    if (!s.equipment.active || addDays(s.nextDue, -s.leadDays) > today) continue;
    await prisma.$transaction(async (tx) => {
      const prev = s.lastTicketId ? await tx.ticket.findUnique({ where: { id: s.lastTicketId } }) : null;
      let next = s.nextDue;
      while (addDays(next, -s.leadDays) <= today) next = addDays(next, s.everyDays);
      if (prev && prev.status !== "CLOSED" && prev.status !== "FIXED") { await tx.serviceSchedule.update({ where: { id: s.id }, data: { nextDue: next } }); return; } // the last one is still open: do not pile up
      const t = await tx.ticket.create({ data: { number: await nextNo(tx, "seq_ticket", "TK"), title: `Service: ${s.title} (${s.equipment.name})`, location: s.equipment.location, roomId: s.equipment.roomId, priority: "MEDIUM", reportedById: "system", equipmentId: s.equipmentId, departmentId: s.equipment.departmentId, targetAt: s.nextDue } });
      await tx.serviceSchedule.update({ where: { id: s.id }, data: { nextDue: next, lastTicketId: t.id } });
      await audit(tx, null, { action: "ticket.scheduled", entity: "Ticket", entityId: t.id, newValue: { schedule: s.id } });
      made++;
    });
  }
  return made;
}

export async function saveAmc(who: Who, a: { equipmentId: string; vendorName: string; startDate: string; endDate: string; cost?: string; notes?: string }) {
  if (d(a.endDate) <= d(a.startDate)) throw new MaintError("The contract must end after it starts");
  return prisma.$transaction(async (tx) => {
    const row = await tx.amc.create({ data: { equipmentId: a.equipmentId, vendorName: a.vendorName.trim(), startDate: d(a.startDate), endDate: d(a.endDate), cost: new Decimal(a.cost || "0"), notes: a.notes || null } });
    await audit(tx, who, { action: "amc.create", entity: "Amc", entityId: row.id, newValue: { vendor: a.vendorName, ends: a.endDate } });
    return row;
  });
}
export async function warnAmcEnding(asOf = todayStr()) {
  const days = await getSetting<number | null>("maintenance.amc_remind_days"); if (days == null) return 0;
  const list = await prisma.amc.findMany({ where: { endDate: { gte: d(asOf), lte: addDays(d(asOf), days) } }, include: { equipment: true } });
  for (const a of list) await prisma.$transaction((tx) => raiseAlert(tx, { type: "AMC_ENDING", severity: "MEDIUM", title: `Service contract for ${a.equipment.name} (${a.vendorName}) ends on ${iso(a.endDate)}`, detail: "Renew it or arrange another service.", entityType: "Amc", entityId: a.id, dedupeKey: `amc-end:${a.id}`, ownerRole: "maintenance_incharge" }));
  return list.length;
}

// A ticket past its target time goes to the in-charge, and later to the owner. Nobody has to remember to chase it.
export async function escalateOverdue(asOf = new Date()) {
  const hours = await getSetting<number | null>("maintenance.escalate_hours"); if (hours == null) return 0;
  const open = await prisma.ticket.findMany({ where: { status: { in: ["OPEN", "ASSIGNED", "IN_PROGRESS"] }, targetAt: { not: null } } });
  let n = 0;
  for (const t of open) {
    const overdueH = (asOf.getTime() - t.targetAt!.getTime()) / 3600000;
    const level = overdueH >= hours * 2 ? 2 : overdueH >= hours ? 1 : 0;
    if (level <= t.escalationLevel) continue;
    await prisma.$transaction(async (tx) => {
      await tx.ticket.update({ where: { id: t.id }, data: { escalationLevel: level, escalatedAt: asOf } });
      await raiseAlert(tx, { type: "MAINT_OVERDUE", severity: level === 2 ? "HIGH" : "MEDIUM", title: `Repair ${t.number} is ${Math.floor(overdueH)} hours past its target: ${t.title}`, detail: level === 2 ? "Escalated to the owner." : "Escalated to the maintenance in-charge.", entityType: "Ticket", entityId: t.id, dedupeKey: `maint-overdue:${t.id}:${level}`, ownerRole: level === 2 ? "owner" : "maintenance_incharge" });
      await audit(tx, null, { action: "ticket.escalate", entity: "Ticket", entityId: t.id, newValue: { level } });
    }); n++;
  }
  return n;
}

// Faults that keep coming back: the same equipment (or the same room) reported many times in a short while.
export async function recurringFaults(asOf = todayStr()) {
  const [count, days] = await Promise.all([getSetting<number | null>("maintenance.recurring_count"), getSetting<number | null>("maintenance.recurring_days")]);
  if (count == null || days == null) return [];
  const since = addDays(d(asOf), -days);
  const tickets = await prisma.ticket.findMany({ where: { createdAt: { gte: since }, reportedById: { not: "system" } }, include: { room: true } });
  const groups = new Map<string, { label: string; ids: string[] }>();
  for (const t of tickets) {
    const key = t.equipmentId ? `eq:${t.equipmentId}` : t.roomId ? `room:${t.roomId}` : t.location ? `loc:${t.location.toLowerCase()}` : null; if (!key) continue;
    const g = groups.get(key) ?? { label: t.equipmentId ? "equipment" : t.room ? `Room ${t.room.number}` : t.location!, ids: [] }; g.ids.push(t.id); groups.set(key, g);
  }
  const out = [];
  for (const [key, g] of groups) if (g.ids.length >= count) {
    let label = g.label; if (key.startsWith("eq:")) label = (await prisma.equipment.findUnique({ where: { id: key.slice(3) } }))?.name ?? "equipment";
    out.push({ key, label, count: g.ids.length, ticketIds: g.ids });
    await prisma.$transaction((tx) => raiseAlert(tx, { type: "RECURRING_FAULT", severity: "MEDIUM", title: `${label} has been reported ${g.ids.length} times in ${days} days`, detail: "Find the cause or replace it.", entityType: "Ticket", entityId: g.ids[0], dedupeKey: `recurring:${key}:${asOf.slice(0, 7)}`, ownerRole: "maintenance_incharge" }));
  }
  return out;
}

export async function costReport(from: string, to: string) {
  const tickets = await prisma.ticket.findMany({ where: { cost: { not: null }, status: { in: ["FIXED", "CLOSED"] }, fixedAt: { gte: d(from), lte: addDays(d(to), 1) } } });
  const eqs = await prisma.equipment.findMany(); const depts = await prisma.department.findMany();
  const sum = (key: (t: (typeof tickets)[number]) => string | null) => { const m = new Map<string, Decimal>(); for (const t of tickets) { const k = key(t) ?? "—"; m.set(k, (m.get(k) ?? new Decimal(0)).plus(dec(t.cost))); } return m; };
  const byEq = sum((t) => t.equipmentId), byDept = sum((t) => t.departmentId);
  return {
    byEquipment: [...byEq].map(([id, amount]) => ({ id, name: eqs.find((e) => e.id === id)?.name ?? "Not linked to equipment", amount })).sort((a, b) => b.amount.comparedTo(a.amount)),
    byDepartment: [...byDept].map(([id, amount]) => ({ id, name: depts.find((x) => x.id === id)?.name ?? "No department", amount })).sort((a, b) => b.amount.comparedTo(a.amount)),
    total: tickets.reduce((a, t) => a.plus(dec(t.cost)), new Decimal(0)),
  };
}

// Every open fault, who has it, how long it has waited.
export async function openFaults() {
  const ts = await prisma.ticket.findMany({ where: { status: { not: "CLOSED" } }, include: { room: true }, orderBy: { createdAt: "asc" } });
  const users = new Map((await prisma.user.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return ts.map((t) => ({ ticket: t, assignee: t.assignedToId ? users.get(t.assignedToId) ?? "?" : null, waitingHours: Math.floor((Date.now() - t.createdAt.getTime()) / 3600000) }));
}
