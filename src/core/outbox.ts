import { prisma, type Tx } from "./db";
import { adapters } from "@/adapters";
import { isOnline } from "./connectivity";

// Anything that needs the internet is written here first, in the same transaction as the business change,
// and delivered later. If the internet is down nothing is lost: it waits and is retried.
export async function enqueue(tx: Tx, e: { kind: string; target?: string; payload: unknown; dedupeKey?: string }) {
  if (e.dedupeKey) {
    const ex = await tx.outbox.findUnique({ where: { dedupeKey: e.dedupeKey } });
    if (ex) return ex;
  }
  return tx.outbox.create({ data: { kind: e.kind, target: e.target, payload: e.payload as any, dedupeKey: e.dedupeKey } });
}

type Handler = (payload: any, target: string | null) => Promise<void>;
const handlers = new Map<string, Handler>();
export const registerOutboxHandler = (kind: string, h: Handler) => handlers.set(kind, h);

registerOutboxHandler("WHATSAPP", async (p, target) => { await adapters().whatsapp.sendTemplate(target!, p.template, p.vars); });

export const MAX_ATTEMPTS = 10;

export async function processOutbox(opts: { kinds?: string[]; limit?: number } = {}) {
  if (!(await isOnline())) return { sent: 0, failed: 0, skipped: -1 }; // offline: leave everything queued
  const due = await prisma.outbox.findMany({
    where: { status: "PENDING", nextAttemptAt: { lte: new Date() }, ...(opts.kinds ? { kind: { in: opts.kinds } } : {}) },
    orderBy: { createdAt: "asc" }, take: opts.limit ?? 50,
  });
  let sent = 0, failed = 0;
  for (const o of due) {
    const h = handlers.get(o.kind);
    try {
      if (!h) throw new Error("No handler for " + o.kind);
      await h(o.payload, o.target);
      await prisma.outbox.update({ where: { id: o.id }, data: { status: "SENT", sentAt: new Date(), attempts: o.attempts + 1, lastError: null } });
      sent++;
    } catch (e: any) {
      const attempts = o.attempts + 1;
      await prisma.outbox.update({ where: { id: o.id }, data: {
        attempts, lastError: String(e?.message ?? e).slice(0, 300), status: attempts >= MAX_ATTEMPTS ? "FAILED" : "PENDING",
        nextAttemptAt: new Date(Date.now() + Math.min(2 ** attempts, 60) * 60_000),
      } });
      failed++;
    }
  }
  return { sent, failed, skipped: 0 };
}
