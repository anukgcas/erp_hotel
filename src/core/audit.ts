import type { Tx } from "./db";

export type Actor = { id: string; name: string } | null;

// BigInt/Decimal/Date safe JSON for old/new values.
export function jsonSafe(v: unknown): any {
  if (v === undefined) return null;
  return JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
}

// Writes one row to the append-only activity log. The hash chain is computed by a database trigger.
// Always call inside the same transaction as the change it describes.
export async function audit(
  tx: Tx,
  actor: Actor,
  e: { action: string; entity: string; entityId?: string; oldValue?: unknown; newValue?: unknown; reason?: string },
) {
  await tx.activityLog.create({
    data: {
      actorId: actor?.id ?? null,
      actorName: actor?.name ?? null,
      action: e.action,
      entity: e.entity,
      entityId: e.entityId ?? null,
      oldValue: e.oldValue === undefined ? undefined : jsonSafe(e.oldValue),
      newValue: e.newValue === undefined ? undefined : jsonSafe(e.newValue),
      reason: e.reason ?? null,
    },
  });
}

export async function verifyChain(tx: Tx): Promise<bigint | null> {
  const r = await tx.$queryRaw<{ b: bigint | null }[]>`SELECT activity_log_first_break() AS b`;
  return r[0]?.b ?? null;
}
