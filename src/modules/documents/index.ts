import { prisma } from "@/core/db";
import { audit } from "@/core/audit";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { d, iso, addDays, todayStr } from "@/core/dates";
import type { SessionUser } from "@/core/auth";
import { systemNotify } from "../messaging";

export class DocError extends Error {}
type Who = { id: string; name: string };
export const CATEGORIES = ["EMPLOYEE", "VENDOR", "MAINTENANCE", "RENTAL", "INVOICE", "LICENCE", "INSURANCE", "WARRANTY", "POLICY", "OTHER"] as const;

// Who may open a document: management, the person responsible for it, or someone with a role on its access list.
export function canOpen(user: SessionUser, doc: { responsibleId: string | null; allowedRoles: unknown }) {
  if (user.permissions.has("docs:all")) return true;
  if (doc.responsibleId === user.id) return true;
  return (doc.allowedRoles as string[]).some((r) => user.roleKeys.includes(r));
}

export async function addDocument(user: SessionUser, x: { category: string; title: string; reference?: string; linkedType?: string; linkedId?: string; expiresOn?: string; remindDays?: number | null; responsibleId?: string; allowedRoles: string[]; attachmentId: string; note?: string }) {
  if (!CATEGORIES.includes(x.category as any)) throw new DocError("Choose the kind of document");
  if (!x.title.trim()) throw new DocError("Give the document a name");
  if (!x.attachmentId) throw new DocError("Attach the file");
  if (!x.allowedRoles.length && !x.responsibleId && !user.permissions.has("docs:all")) throw new DocError("Choose who may open it");
  return prisma.$transaction(async (tx) => {
    const doc = await tx.document.create({ data: { category: x.category, title: x.title.trim(), reference: x.reference?.trim() || null, linkedType: x.linkedType || null, linkedId: x.linkedId || null, expiresOn: x.expiresOn ? d(x.expiresOn) : null, remindDays: x.remindDays ?? null, responsibleId: x.responsibleId || null, allowedRoles: x.allowedRoles, createdById: user.id } });
    await tx.documentVersion.create({ data: { documentId: doc.id, attachmentId: x.attachmentId, note: x.note ?? "First copy", byId: user.id, byName: user.name } });
    await audit(tx, user, { action: "document.add", entity: "Document", entityId: doc.id, newValue: { title: doc.title, category: doc.category, allowedRoles: x.allowedRoles } });
    return doc;
  });
}

// A renewed licence or a corrected copy: the old copy stays in the history.
export async function addVersion(user: SessionUser, docId: string, attachmentId: string, note: string, newExpiry?: string) {
  const doc = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
  if (!canOpen(user, doc)) throw new DocError("You cannot open this document");
  if (!attachmentId) throw new DocError("Attach the file");
  await prisma.$transaction(async (tx) => {
    await tx.documentVersion.create({ data: { documentId: docId, attachmentId, note: note.trim() || "New copy", byId: user.id, byName: user.name } });
    if (newExpiry) await tx.document.update({ where: { id: docId }, data: { expiresOn: d(newExpiry) } });
    await audit(tx, user, { action: "document.version", entity: "Document", entityId: docId, oldValue: { expiresOn: doc.expiresOn ? iso(doc.expiresOn) : null }, newValue: { expiresOn: newExpiry ?? null } });
  });
}
export async function setAccess(user: SessionUser, docId: string, allowedRoles: string[], responsibleId?: string) {
  const doc = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
  if (!user.permissions.has("docs:all") && doc.createdById !== user.id) throw new DocError("Only the person who added it, or management, can change who may open it");
  await prisma.$transaction(async (tx) => {
    await tx.document.update({ where: { id: docId }, data: { allowedRoles, responsibleId: responsibleId || null } });
    await audit(tx, user, { action: "document.access", entity: "Document", entityId: docId, oldValue: { allowedRoles: doc.allowedRoles }, newValue: { allowedRoles } });
  });
}
export async function archiveDocument(user: SessionUser, docId: string) {
  const doc = await prisma.document.findUniqueOrThrow({ where: { id: docId } });
  if (!canOpen(user, doc)) throw new DocError("You cannot open this document");
  await prisma.$transaction(async (tx) => { await tx.document.update({ where: { id: docId }, data: { archived: true } }); await audit(tx, user, { action: "document.archive", entity: "Document", entityId: docId }); });
}

export async function listDocuments(user: SessionUser, f: { category?: string; q?: string; expiringWithin?: number } = {}) {
  const docs = await prisma.document.findMany({ where: { archived: false, ...(f.category ? { category: f.category } : {}), ...(f.q ? { OR: [{ title: { contains: f.q, mode: "insensitive" } }, { reference: { contains: f.q, mode: "insensitive" } }] } : {}), ...(f.expiringWithin != null ? { expiresOn: { lte: addDays(d(todayStr()), f.expiringWithin) } } : {}) }, include: { versions: { orderBy: { createdAt: "desc" } } }, orderBy: [{ expiresOn: "asc" }, { title: "asc" }] });
  return docs.filter((x) => canOpen(user, x));
}
export async function getDocument(user: SessionUser, id: string) {
  const doc = await prisma.document.findUniqueOrThrow({ where: { id }, include: { versions: { orderBy: { createdAt: "desc" } } } });
  if (!canOpen(user, doc)) throw new DocError("You cannot open this document");
  return doc;
}
// Used when a file is requested: may this person open this stored file?
export async function mayOpenAttachment(user: SessionUser, attachmentId: string) {
  const v = await prisma.documentVersion.findFirst({ where: { attachmentId }, include: { document: true } });
  return v ? canOpen(user, v.document) : true; // files that are not in the document store are handled elsewhere
}

// The person responsible is reminded before a document expires; how many days ahead is a setting (or set on the document).
export async function runDocumentReminders(asOf = todayStr()) {
  const dflt = await getSetting<number | null>("docs.remind_days"); let n = 0;
  for (const doc of await prisma.document.findMany({ where: { archived: false, expiresOn: { not: null } } })) {
    const ahead = doc.remindDays ?? dflt; if (ahead == null) continue;
    const exp = iso(doc.expiresOn!); const left = Math.round((doc.expiresOn!.getTime() - d(asOf).getTime()) / 86400000);
    if (left > ahead) continue;
    const expired = left < 0;
    const title = expired ? `Expired: ${doc.title} (${exp})` : `${doc.title} expires on ${exp} (${left} days)`;
    await prisma.$transaction((tx) => raiseAlert(tx, { type: "DOCUMENT_EXPIRY", severity: expired || left <= 7 ? "HIGH" : "MEDIUM", title, detail: "Renew it and add the new copy in Documents.", entityType: "Document", entityId: doc.id, dedupeKey: `doc-expiry:${doc.id}:${exp}:${expired ? "x" : "s"}` }));
    if (doc.responsibleId) await systemNotify(doc.responsibleId, title + ". Renew it and add the new copy in Documents.");
    n++;
  }
  return n;
}
export type { Who };
