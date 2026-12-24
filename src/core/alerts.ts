import { prisma, type Tx } from "./db";
import { audit, type Actor } from "./audit";
import type { SessionUser } from "./auth";

export class AlertError extends Error {}

export async function raiseAlert(tx: Tx, a: {
  type: string; title: string; detail?: string; severity?: "LOW" | "MEDIUM" | "HIGH";
  entityType?: string; entityId?: string; dedupeKey?: string; ownerRole?: string;
}) {
  if (a.dedupeKey) {
    const ex = await tx.alert.findUnique({ where: { dedupeKey: a.dedupeKey } });
    if (ex) return ex; // already raised: do not spam, and do not reopen an accepted one
  }
  const al = await tx.alert.create({ data: { type: a.type, title: a.title, detail: a.detail, severity: a.severity ?? "MEDIUM", entityType: a.entityType, entityId: a.entityId, dedupeKey: a.dedupeKey, ownerRole: a.ownerRole ?? "owner" } });
  await audit(tx, null, { action: "alert.raise", entity: "Alert", entityId: al.id, newValue: { type: a.type, title: a.title } });
  return al;
}

// Staff record why it happened; it stays open until a different, senior person accepts the explanation.
export async function explainAlert(user: SessionUser, id: string, text: string) {
  if (!text.trim()) throw new AlertError("An explanation is required");
  await prisma.$transaction(async (tx) => {
    const al = await tx.alert.findUnique({ where: { id } });
    if (!al) throw new AlertError("Alert not found");
    if (al.status === "ACCEPTED") throw new AlertError("Alert is already closed");
    await tx.alert.update({ where: { id }, data: { status: "EXPLAINED", explanation: text.trim(), explainedById: user.id, explainedAt: new Date(), acceptedById: null, acceptedAt: null } });
    await audit(tx, { id: user.id, name: user.name }, { action: "alert.explain", entity: "Alert", entityId: id, reason: text });
  });
}

export async function acceptAlert(user: SessionUser, id: string) {
  await prisma.$transaction(async (tx) => {
    const al = await tx.alert.findUnique({ where: { id } });
    if (!al) throw new AlertError("Alert not found");
    if (al.status !== "EXPLAINED") throw new AlertError("Only an explained alert can be accepted");
    if (al.explainedById === user.id) throw new AlertError("A different person must accept the explanation");
    await tx.alert.update({ where: { id }, data: { status: "ACCEPTED", acceptedById: user.id, acceptedAt: new Date() } });
    await audit(tx, { id: user.id, name: user.name }, { action: "alert.accept", entity: "Alert", entityId: id });
  });
}

export const openAlertCount = () => prisma.alert.count({ where: { status: { not: "ACCEPTED" } } });
