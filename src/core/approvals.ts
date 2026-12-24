import { Prisma } from "@prisma/client";
import Decimal from "decimal.js";
import { prisma, type Tx } from "./db";
import { audit } from "./audit";
import type { SessionUser } from "./auth";

export class ApprovalError extends Error {}

// Modules register what happens when a request is fully approved (runs in the same transaction).
type Handler = (tx: Tx, req: { id: string; actionType: string; entityType: string | null; entityId: string | null; amount: Decimal | null; payload: unknown }) => Promise<void>;
// Several modules may handle the same action type (e.g. bill changes on guest bills and on restaurant bills);
// each handler checks entityType and ignores requests that are not its own.
const handlers = new Map<string, Handler[]>();
export function registerApprovalHandler(actionType: string, fn: Handler) { handlers.set(actionType, [...(handlers.get(actionType) ?? []), fn]); }

// Called when a request ends WITHOUT approval (rejected or cancelled), so the thing waiting on it can be marked accordingly.
type ClosedHandler = (tx: Tx, req: { id: string; actionType: string; entityType: string | null; entityId: string | null; payload: unknown }, outcome: "REJECTED" | "CANCELLED") => Promise<void>;
const closedHandlers = new Map<string, ClosedHandler[]>();
export function registerClosedHandler(actionType: string, fn: ClosedHandler) { closedHandlers.set(actionType, [...(closedHandlers.get(actionType) ?? []), fn]); }

const actorOf = (u: SessionUser) => ({ id: u.id, name: u.name });

export async function requestApproval(
  user: SessionUser,
  input: { actionType: string; reason: string; amount?: Decimal | null; entityType?: string; entityId?: string; payload?: unknown },
  db?: Tx, // pass the caller's transaction so the request commits or rolls back together with the work that needs it
) {
  if (!input.reason.trim()) throw new ApprovalError("A reason is required");
  const run = async (tx: Tx) => {
    const policy = await tx.approvalPolicy.findUnique({ where: { actionType: input.actionType }, include: { levels: true } });
    // Fail closed: an action with no active policy cannot proceed.
    if (!policy || !policy.active) throw new ApprovalError(`No active approval policy for ${input.actionType}`);
    const amount = input.amount ?? null;
    const levels = policy.levels
      .filter((l) => l.minAmount === null || (amount !== null && amount.gte(l.minAmount.toString())))
      .sort((a, b) => a.level - b.level);
    if (levels.length === 0) throw new ApprovalError("Policy has no level that applies to this request");
    const req = await tx.approvalRequest.create({
      data: {
        actionType: input.actionType, entityType: input.entityType, entityId: input.entityId,
        amount: amount ?? undefined, reason: input.reason.trim(),
        payload: input.payload === undefined ? undefined : (input.payload as Prisma.InputJsonValue),
        requestedById: user.id,
        steps: { create: levels.map((l, i) => ({ level: i + 1, approverRoleKey: l.approverRoleKey })) },
      },
      include: { steps: true },
    });
    await audit(tx, actorOf(user), { action: "approval.request", entity: "ApprovalRequest", entityId: req.id,
      newValue: { actionType: req.actionType, amount: amount?.toString(), steps: req.steps.map((s) => s.approverRoleKey) }, reason: input.reason });
    return req;
  };
  return db ? run(db) : prisma.$transaction(run);
}

export async function decide(user: SessionUser, requestId: string, decision: "APPROVED" | "REJECTED", comment: string) {
  if (decision === "REJECTED" && !comment.trim()) throw new ApprovalError("A reason is required to reject");
  return prisma.$transaction(async (tx) => {
    // Lock the request row so two approvers cannot race.
    await tx.$queryRaw`SELECT id FROM "ApprovalRequest" WHERE id = ${requestId} FOR UPDATE`;
    const req = await tx.approvalRequest.findUnique({ where: { id: requestId }, include: { steps: { orderBy: { level: "asc" } } } });
    if (!req) throw new ApprovalError("Request not found");
    if (req.status !== "PENDING") throw new ApprovalError("Request is already " + req.status.toLowerCase());
    if (req.requestedById === user.id) throw new ApprovalError("You cannot approve your own request");
    const step = req.steps.find((s) => s.status === "PENDING");
    if (!step) throw new ApprovalError("No pending step");
    if (!user.roleKeys.includes(step.approverRoleKey)) throw new ApprovalError("This step needs the " + step.approverRoleKey + " role");
    // One person cannot satisfy two levels of the same request.
    if (req.steps.some((s) => s.decidedById === user.id)) throw new ApprovalError("You already decided an earlier level of this request");

    await tx.approvalStep.update({ where: { id: step.id }, data: { status: decision, decidedById: user.id, decidedAt: new Date(), comment: comment || null } });
    const remaining = req.steps.filter((s) => s.status === "PENDING" && s.id !== step.id);
    let final: "PENDING" | "APPROVED" | "REJECTED" = "PENDING";
    if (decision === "REJECTED") {
      final = "REJECTED";
      for (const s of remaining) await tx.approvalStep.update({ where: { id: s.id }, data: { status: "CANCELLED" } }).catch(() => {});
    } else if (remaining.length === 0) final = "APPROVED";

    if (final !== "PENDING") {
      await tx.approvalRequest.update({ where: { id: req.id }, data: { status: final, decidedAt: new Date() } });
      if (final === "REJECTED") for (const h of closedHandlers.get(req.actionType) ?? []) await h(tx, { id: req.id, actionType: req.actionType, entityType: req.entityType, entityId: req.entityId, payload: req.payload }, "REJECTED");
      if (final === "APPROVED") {
        for (const h of handlers.get(req.actionType) ?? []) await h(tx, { id: req.id, actionType: req.actionType, entityType: req.entityType, entityId: req.entityId, amount: req.amount ? new Decimal(req.amount.toString()) : null, payload: req.payload });
      }
    }
    await audit(tx, actorOf(user), { action: `approval.${decision.toLowerCase()}`, entity: "ApprovalRequest", entityId: req.id,
      oldValue: { status: req.status }, newValue: { status: final, level: step.level }, reason: comment || undefined });
    return final;
  });
}

export async function cancelRequest(user: SessionUser, requestId: string) {
  await prisma.$transaction(async (tx) => {
    const req = await tx.approvalRequest.findUnique({ where: { id: requestId } });
    if (!req || req.requestedById !== user.id) throw new ApprovalError("Not your request");
    if (req.status !== "PENDING") throw new ApprovalError("Request is already " + req.status.toLowerCase());
    await tx.approvalRequest.update({ where: { id: requestId }, data: { status: "CANCELLED", decidedAt: new Date() } });
    for (const h of closedHandlers.get(req.actionType) ?? []) await h(tx, { id: req.id, actionType: req.actionType, entityType: req.entityType, entityId: req.entityId, payload: req.payload }, "CANCELLED");
    await audit(tx, actorOf(user), { action: "approval.cancel", entity: "ApprovalRequest", entityId: requestId });
  });
}

// Requests currently waiting on this user (right role, not their own).
export async function pendingFor(user: SessionUser) {
  const reqs = await prisma.approvalRequest.findMany({
    where: { status: "PENDING", requestedById: { not: user.id } },
    include: { steps: { orderBy: { level: "asc" } } }, orderBy: { createdAt: "asc" },
  });
  return reqs.filter((r) => {
    const s = r.steps.find((x) => x.status === "PENDING");
    return s && user.roleKeys.includes(s.approverRoleKey) && !r.steps.some((x) => x.decidedById === user.id);
  });
}
