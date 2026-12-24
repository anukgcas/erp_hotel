import Decimal from "decimal.js";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { nextNo } from "@/core/numbers";
import { raiseAlert } from "@/core/alerts";
import { registerApprovalHandler } from "@/core/approvals";

export class StockError extends Error {}
type Who = { id: string; name: string };
type Loc = "WAREHOUSE" | "BAR" | "HOUSEKEEPING" | "TRANSIT";
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());

export async function onHand(db: Tx | typeof prisma, itemId: string, location: Loc): Promise<Decimal> {
  const r = await db.stockLedger.aggregate({ _sum: { qty: true }, where: { itemId, location } });
  return dec(r._sum.qty);
}

export async function postLedger(tx: Tx, e: { itemId: string; location: Loc; qty: Decimal; reason: string; refType?: string; refId?: string; note?: string; byId?: string | null }) {
  if (e.qty.isZero()) return;
  await tx.stockLedger.create({ data: { itemId: e.itemId, location: e.location, qty: e.qty, reason: e.reason, refType: e.refType, refId: e.refId, note: e.note, byId: e.byId ?? null } });
}

const positive = (s: string, what: string) => {
  const q = new Decimal(s || "0");
  if (!q.isFinite() || q.lte(0)) throw new StockError(`${what} must be more than zero`);
  return q;
};

// Opening stock and goods arriving. (The Purchase module in Stage 3 will feed this through goods-received notes.)
export async function receiveStock(who: Who, itemId: string, location: Loc, qty: string, reason: "OPENING" | "RECEIPT", note?: string) {
  const q = positive(qty, "Quantity");
  await prisma.$transaction(async (tx) => {
    await tx.item.findUniqueOrThrow({ where: { id: itemId } });
    await postLedger(tx, { itemId, location, qty: q, reason, note, byId: who.id });
    await audit(tx, who, { action: "stock.receive", entity: "Item", entityId: itemId, newValue: { location, qty: q.toString(), reason, note } });
  });
}

export async function issueStock(who: Who, itemId: string, location: Loc, qty: string, note: string) {
  const q = positive(qty, "Quantity");
  if (!note.trim()) throw new StockError("Say what it was used for");
  await prisma.$transaction(async (tx) => {
    const have = await onHand(tx, itemId, location);
    if (have.lt(q)) throw new StockError(`Only ${have.toString()} on hand`);
    await postLedger(tx, { itemId, location, qty: q.neg(), reason: "ISSUE", note, byId: who.id });
    await audit(tx, who, { action: "stock.issue", entity: "Item", entityId: itemId, newValue: { location, qty: q.toString(), note } });
  });
}

// Total on hand across the hotel (stock in transit is excluded until it arrives).
export async function totalOnHand(db: Tx | typeof prisma, itemId: string) {
  const r = await db.stockLedger.aggregate({ _sum: { qty: true }, where: { itemId, location: { not: "TRANSIT" } } });
  return dec(r._sum.qty);
}

export async function lowStock() {
  const items = await prisma.item.findMany({ where: { active: true, reorderLevel: { gt: 0 } }, include: { unit: true } });
  const out: { item: (typeof items)[number]; qty: Decimal }[] = [];
  for (const i of items) { const q = await totalOnHand(prisma, i.id); if (q.lt(dec(i.reorderLevel))) out.push({ item: i, qty: q }); }
  return out;
}

// ---------------------------------------------------------------- warehouse -> bar, confirmed by both sides
export async function sendTransfer(who: Who, lines: { itemId: string; qty: string }[], note?: string) {
  if (!lines.length) throw new StockError("Add at least one item");
  return prisma.$transaction(async (tx) => {
    const t = await tx.stockTransfer.create({ data: { number: await nextNo(tx, "seq_transfer", "TR"), sentById: who.id, note } });
    for (const l of lines) {
      const q = positive(l.qty, "Quantity");
      const have = await onHand(tx, l.itemId, "WAREHOUSE");
      if (have.lt(q)) { const it = await tx.item.findUniqueOrThrow({ where: { id: l.itemId } }); throw new StockError(`Warehouse has only ${have.toString()} of ${it.name}`); }
      await tx.stockTransferLine.create({ data: { transferId: t.id, itemId: l.itemId, sentQty: q } });
      await postLedger(tx, { itemId: l.itemId, location: "WAREHOUSE", qty: q.neg(), reason: "TRANSFER_OUT", refType: "StockTransfer", refId: t.id, byId: who.id });
      await postLedger(tx, { itemId: l.itemId, location: "TRANSIT", qty: q, reason: "TRANSFER_OUT", refType: "StockTransfer", refId: t.id, byId: who.id });
    }
    await audit(tx, who, { action: "transfer.send", entity: "StockTransfer", entityId: t.id, newValue: { number: t.number, lines } });
    return t;
  });
}

export async function receiveTransfer(who: Who, transferId: string, received: { lineId: string; qty: string }[]) {
  return prisma.$transaction(async (tx) => {
    const t = await tx.stockTransfer.findUniqueOrThrow({ where: { id: transferId }, include: { lines: true } });
    if (t.status !== "SENT") throw new StockError("This transfer has already been confirmed");
    if (t.sentById === who.id) throw new StockError("The person who sent the stock cannot confirm receiving it");
    let mismatch = false;
    const diffs: string[] = [];
    for (const l of t.lines) {
      const r = received.find((x) => x.lineId === l.id);
      if (!r) throw new StockError("Enter the quantity received for every item");
      const q = new Decimal(r.qty || "0");
      if (!q.isFinite() || q.lt(0)) throw new StockError("Received quantity cannot be negative");
      await tx.stockTransferLine.update({ where: { id: l.id }, data: { receivedQty: q } });
      await postLedger(tx, { itemId: l.itemId, location: "TRANSIT", qty: dec(l.sentQty).neg(), reason: "TRANSFER_IN", refType: "StockTransfer", refId: t.id, byId: who.id });
      await postLedger(tx, { itemId: l.itemId, location: "BAR", qty: q, reason: "TRANSFER_IN", refType: "StockTransfer", refId: t.id, byId: who.id });
      if (!q.eq(dec(l.sentQty))) {
        mismatch = true;
        // The stock left transit in full and only the received amount reached the bar, so the shortfall is simply missing
        // from the books; it is flagged for review below rather than hidden in a transit balance.
        const item = await tx.item.findUniqueOrThrow({ where: { id: l.itemId } });
        diffs.push(`${item.name}: sent ${dec(l.sentQty).toString()}, received ${q.toString()}`);
      }
    }
    await tx.stockTransfer.update({ where: { id: t.id }, data: { status: mismatch ? "DISCREPANCY" : "RECEIVED", receivedById: who.id, receivedAt: new Date() } });
    await audit(tx, who, { action: mismatch ? "transfer.discrepancy" : "transfer.receive", entity: "StockTransfer", entityId: t.id, newValue: { diffs } });
    if (mismatch) await raiseAlert(tx, { type: "TRANSFER_MISMATCH", severity: "HIGH", title: `Transfer ${t.number}: bar received a different quantity than the warehouse sent`, detail: diffs.join("; "), entityType: "StockTransfer", entityId: t.id, dedupeKey: "transfer:" + t.id });
    return mismatch ? "DISCREPANCY" : "RECEIVED";
  });
}

// ---------------------------------------------------------------- liquor weighing
export async function setLiquorSpec(who: Who, itemId: string, size: string, empty: string, density: string) {
  const s = new Decimal(size), e = new Decimal(empty), d = new Decimal(density);
  if (![s, e, d].every((x) => x.isFinite() && x.gt(0))) throw new StockError("Bottle size, empty weight and density must all be more than zero");
  if (d.lt("0.5") || d.gt("1.5")) throw new StockError("Density should be about 0.94 g/ml for spirits. Check the figure.");
  await prisma.$transaction(async (tx) => {
    const old = await tx.liquorSpec.findUnique({ where: { itemId } });
    await tx.liquorSpec.upsert({ where: { itemId }, create: { itemId, bottleSizeMl: s, emptyWeightG: e, densityGPerMl: d }, update: { bottleSizeMl: s, emptyWeightG: e, densityGPerMl: d } });
    await audit(tx, who, { action: "liquor_spec.set", entity: "Item", entityId: itemId, oldValue: old, newValue: { size, empty, density } });
  });
}

export type Spec = { bottleSizeMl: Decimal.Value; emptyWeightG: Decimal.Value; densityGPerMl: Decimal.Value };

// ml left in an open bottle = (weight on scale − empty bottle weight) / density
export function weightToMl(weightG: Decimal.Value, spec: Spec): Decimal {
  const ml = new Decimal(weightG).minus(new Decimal(spec.emptyWeightG)).div(new Decimal(spec.densityGPerMl));
  if (ml.gt(new Decimal(spec.bottleSizeMl).times("1.05"))) throw new StockError("That weight is more than a full bottle can hold. Check the scale reading.");
  if (ml.lt(-5)) throw new StockError("That weight is below the empty bottle. Check the scale reading.");
  return Decimal.max(ml, 0).toDecimalPlaces(1);
}
export const openBottlesMl = (weights: Decimal.Value[], spec: Spec) => weights.reduce<Decimal>((a, w) => a.plus(weightToMl(w, spec)), new Decimal(0));

// ---------------------------------------------------------------- approved corrections and write-offs
export function registerStockHandlers() {
  registerApprovalHandler("stock.correction", async (tx, r) => {
    if (r.entityType !== "BarDay") return;
    const p = r.payload as { lines: { itemId: string; delta: string }[] };
    for (const l of p.lines) await postLedger(tx, { itemId: l.itemId, location: "BAR", qty: new Decimal(l.delta), reason: "CORRECTION", refType: "BarDay", refId: r.entityId ?? undefined, note: "Approved stock correction " + r.id });
    await audit(tx, null, { action: "stock.correction_applied", entity: "BarDay", entityId: r.entityId ?? undefined, newValue: { approval: r.id, lines: p.lines } });
  });
  registerApprovalHandler("stock.write_off", async (tx, r) => {
    if (r.entityType !== "BarAdjustment") return;
    const adj = await tx.barAdjustment.findUniqueOrThrow({ where: { id: r.entityId! } });
    if (adj.appliedAt) return;
    await postLedger(tx, { itemId: adj.itemId, location: "BAR", qty: dec(adj.qty).neg(), reason: adj.kind, refType: "BarAdjustment", refId: adj.id, note: adj.reason });
    await tx.barAdjustment.update({ where: { id: adj.id }, data: { appliedAt: new Date() } });
    await audit(tx, null, { action: "bar.adjustment_applied", entity: "BarAdjustment", entityId: adj.id, newValue: { kind: adj.kind, qty: adj.qty.toString(), approval: r.id } });
  });
}
registerStockHandlers();
