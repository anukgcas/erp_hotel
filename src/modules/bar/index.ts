import Decimal from "decimal.js";
import { prisma, type Tx } from "@/core/db";
import { audit } from "@/core/audit";
import { raiseAlert } from "@/core/alerts";
import { getSetting } from "@/core/settings";
import { d, todayStr } from "@/core/dates";
import { requestApproval } from "@/core/approvals";
import type { SessionUser } from "@/core/auth";
import { onHand, openBottlesMl, StockError } from "../stock";

export class BarError extends Error {}
type Who = { id: string; name: string };
const dec = (v: { toString(): string } | null | undefined) => new Decimal((v ?? 0).toString());

// Items the bar tracks: anything sold on the menu that is linked to a stock item.
export async function trackedItems(db: Tx | typeof prisma = prisma) {
  const links = await db.menuItem.findMany({ where: { stockItemId: { not: null }, active: true }, select: { stockItemId: true } });
  const ids = [...new Set(links.map((l) => l.stockItemId!))];
  const items = await db.item.findMany({ where: { id: { in: ids } }, include: { unit: true }, orderBy: { name: "asc" } });
  const specs = await db.liquorSpec.findMany({ where: { itemId: { in: ids } } });
  return items.map((i) => ({ item: i, spec: specs.find((s) => s.itemId === i.id) ?? null }));
}

export type CountEntry = { itemId: string; sealedUnits: string; openWeightsG?: string[] };

// Liquor: sealed bottles x bottle size + the ml worked out from each open bottle's weight. Beer and sealed drinks: units.
export async function measure(db: Tx | typeof prisma, e: CountEntry) {
  const item = await db.item.findUniqueOrThrow({ where: { id: e.itemId } });
  const sealed = new Decimal(e.sealedUnits || "0");
  if (!sealed.isFinite() || sealed.lt(0)) throw new BarError(`${item.name}: sealed count cannot be negative`);
  const weights = (e.openWeightsG ?? []).filter((w) => w !== "");
  const spec = await db.liquorSpec.findUnique({ where: { itemId: e.itemId } });
  if (item.isLiquor && item.unitId && (spec || weights.length)) {
    if (!spec) throw new BarError(`Set the bottle size, empty weight and density for ${item.name} first (Stock page).`);
    try {
      return { item, sealed, weights, measured: sealed.times(dec(spec.bottleSizeMl)).plus(openBottlesMl(weights, spec)) };
    } catch (err) { if (err instanceof StockError) throw new BarError(`${item.name}: ${err.message}`); throw err; }
  }
  if (weights.length) throw new BarError(`${item.name} is counted in units, not by weight`);
  return { item, sealed, weights, measured: sealed };
}

export async function currentBarDay() { return prisma.barDay.findFirst({ where: { status: "OPEN" }, orderBy: { openedAt: "desc" } }); }

// The previous night's closing figure (what the physical count said), or the ledger balance on the very first day.
async function expectedOpening(tx: Tx, itemId: string): Promise<Decimal> {
  const prev = await tx.barCountLine.findFirst({ where: { itemId, kind: "CLOSING" }, orderBy: { barDay: { date: "desc" } } });
  return prev ? dec(prev.measured) : onHand(tx, itemId, "BAR");
}

export async function openBarDay(who: Who, entries: CountEntry[], dateStr = todayStr()) {
  const tracked = await trackedItems();
  if (!tracked.length) throw new BarError("No menu items are linked to stock items yet");
  const missing = tracked.filter((t) => !entries.some((e) => e.itemId === t.item.id));
  if (missing.length) throw new BarError("Count every item. Missing: " + missing.map((m) => m.item.name).join(", "));
  return prisma.$transaction(async (tx) => {
    if (await tx.barDay.findFirst({ where: { status: "OPEN" } })) throw new BarError("A bar day is already open. Close it first.");
    if (await tx.barDay.findUnique({ where: { date: d(dateStr) } })) throw new BarError("This date has already been used for a bar day");
    const day = await tx.barDay.create({ data: { date: d(dateStr), openedById: who.id } });
    const diffs: string[] = [];
    for (const e of entries) {
      const m = await measure(tx, e);
      const exp = await expectedOpening(tx, e.itemId);
      await tx.barCountLine.create({ data: { barDayId: day.id, kind: "OPENING", itemId: e.itemId, sealedUnits: m.sealed, openWeightsG: m.weights, measured: m.measured } });
      if (!m.measured.eq(exp)) {
        diffs.push(`${m.item.name}: expected ${exp.toFixed(1)}, found ${m.measured.toFixed(1)}`);
        await raiseAlert(tx, { type: "BAR_OPENING_MISMATCH", severity: "HIGH", title: `Bar opening stock of ${m.item.name} differs from last night's closing`, detail: `Expected ${exp.toFixed(1)}, counted ${m.measured.toFixed(1)}. Something moved overnight.`, entityType: "BarDay", entityId: day.id, dedupeKey: `bar-open:${day.id}:${e.itemId}` });
      }
    }
    await audit(tx, who, { action: "bar.open_day", entity: "BarDay", entityId: day.id, newValue: { date: dateStr, items: entries.length, differences: diffs } });
    return { day, diffs };
  }, { timeout: 30000 });
}

// Free drinks and wastage are recorded with a reason, then approved before stock is reduced.
export async function requestAdjustment(user: SessionUser, kind: "FREE" | "WASTAGE", itemId: string, qty: string, reason: string) {
  const q = new Decimal(qty || "0");
  if (!q.isFinite() || q.lte(0)) throw new BarError("Quantity must be more than zero");
  if (!reason.trim()) throw new BarError("A reason is required");
  const item = await prisma.item.findUniqueOrThrow({ where: { id: itemId } });
  const adj = await prisma.barAdjustment.create({ data: { kind, itemId, qty: q, reason: reason.trim(), createdById: user.id } });
  const req = await requestApproval(user, { actionType: "stock.write_off", reason: `${kind === "FREE" ? "Free drink" : "Wastage"}: ${q.toString()} ${item.name}. ${reason.trim()}`, amount: q.times(dec(item.cost)), entityType: "BarAdjustment", entityId: adj.id });
  await prisma.barAdjustment.update({ where: { id: adj.id }, data: { requestId: req.id } });
  return req;
}

export async function dayMovements(db: Tx | typeof prisma, itemId: string, from: Date, to: Date) {
  const rows = await db.stockLedger.groupBy({ by: ["reason"], where: { itemId, location: "BAR", at: { gte: from, lte: to } }, _sum: { qty: true } });
  const g = (r: string) => dec(rows.find((x) => x.reason === r)?._sum.qty);
  return { received: g("TRANSFER_IN"), sold: g("SALE").plus(g("SALE_REVERSAL")).neg(), freeOut: g("FREE").neg(), wastage: g("WASTAGE").neg() };
}

export async function closeBarDay(user: SessionUser, dayId: string, entries: CountEntry[]) {
  const tracked = await trackedItems();
  const missing = tracked.filter((t) => !entries.some((e) => e.itemId === t.item.id));
  if (missing.length) throw new BarError("Count every item. Missing: " + missing.map((m) => m.item.name).join(", "));
  const tolerance = dec(await getSetting<number | null>("liquor.variance_tolerance_ml")); // not set = 0, i.e. any difference is flagged
  return prisma.$transaction(async (tx) => {
    const day = await tx.barDay.findUniqueOrThrow({ where: { id: dayId }, include: { counts: true } });
    if (day.status !== "OPEN") throw new BarError("This bar day is already closed");
    if (await tx.order.count({ where: { status: "PENDING_CONFIRM", outlet: "BAR" } })) throw new BarError("Confirm or cancel the bar orders that are still waiting");
    if (await tx.barAdjustment.count({ where: { appliedAt: null, createdAt: { gte: day.openedAt } } })) throw new BarError("Some free-drink or wastage entries are still waiting for approval. Get them approved first, or the day's figures will be wrong.");
    const closedAt = new Date();
    const lines: { itemId: string; name: string; unit: string; variance: Decimal; delta: Decimal }[] = [];
    for (const e of entries) {
      const m = await measure(tx, e);
      await tx.barCountLine.create({ data: { barDayId: day.id, kind: "CLOSING", itemId: e.itemId, sealedUnits: m.sealed, openWeightsG: m.weights, measured: m.measured } });
      const opening = dec(day.counts.find((c) => c.kind === "OPENING" && c.itemId === e.itemId)?.measured);
      const mv = await dayMovements(tx, e.itemId, day.openedAt, closedAt);
      const expected = opening.plus(mv.received).minus(mv.sold).minus(mv.freeOut).minus(mv.wastage);
      const variance = m.measured.minus(expected); // negative = missing, positive = extra
      await tx.barVarianceLine.create({ data: { barDayId: day.id, itemId: e.itemId, opening, received: mv.received, sold: mv.sold, freeOut: mv.freeOut, wastage: mv.wastage, expected, counted: m.measured, variance } });
      if (variance.abs().gt(tolerance)) {
        const unit = m.item.isLiquor && (await tx.liquorSpec.findUnique({ where: { itemId: e.itemId } })) ? "ml" : "units";
        lines.push({ itemId: e.itemId, name: m.item.name, unit, variance, delta: m.measured.minus(await onHand(tx, e.itemId, "BAR")) });
        await raiseAlert(tx, { type: "BAR_VARIANCE", severity: "HIGH", title: `${m.item.name}: ${variance.abs().toFixed(1)} ${unit} ${variance.lt(0) ? "unexplained consumption" : "unexplained surplus"}`, detail: `Sales and records say ${expected.toFixed(1)} should be left; the count found ${m.measured.toFixed(1)}.`, entityType: "BarDay", entityId: day.id, dedupeKey: `bar-var:${day.id}:${e.itemId}` });
      }
    }
    let requestId: string | null = null;
    const toCorrect = lines.filter((l) => !l.delta.isZero());
    if (toCorrect.length) {
      // The books are brought in line with the physical count only after someone approves it.
      const req = await requestApproval(user, { actionType: "stock.correction", reason: `Bar closing ${day.date.toISOString().slice(0, 10)}: align stock with physical count for ${toCorrect.map((l) => l.name).join(", ")}`, amount: null, entityType: "BarDay", entityId: day.id, payload: { lines: toCorrect.map((l) => ({ itemId: l.itemId, delta: l.delta.toString() })) } }, tx);
      requestId = req.id;
    }
    await tx.barDay.update({ where: { id: day.id }, data: { status: "CLOSED", closedById: user.id, closedAt, correctionRequestId: requestId } });
    await audit(tx, user, { action: "bar.close_day", entity: "BarDay", entityId: day.id, newValue: { flagged: lines.map((l) => `${l.name}: ${l.variance.toFixed(1)} ${l.unit}`), correctionRequest: requestId } });
    return { flagged: lines, requestId };
  }, { timeout: 30000 });
}

// Brand-by-brand difference report, plus bills against payments for the same period.
export async function barReport(dayId: string) {
  const day = await prisma.barDay.findUniqueOrThrow({ where: { id: dayId } });
  const lines = await prisma.barVarianceLine.findMany({ where: { barDayId: dayId } });
  const items = await prisma.item.findMany({ where: { id: { in: lines.map((l) => l.itemId) } } });
  const to = day.closedAt ?? new Date();
  // a table's bill can be opened before the bar day starts, so pick bills by the orders placed in the window
  const bills = await prisma.bill.findMany({ where: { outlet: "BAR", orders: { some: { createdAt: { gte: day.openedAt, lte: to } } } }, select: { id: true } });
  let billed = new Decimal(0), collected = new Decimal(0);
  const methods: Record<string, Decimal> = {};
  for (const b of bills) {
    const { billSummary } = await import("../restaurant");
    const s = await billSummary(prisma, b.id);
    billed = billed.plus(s.total);
    for (const p of s.bill.payments) { const v = p.kind === "REFUND" ? dec(p.amount).neg() : dec(p.amount); collected = collected.plus(v); methods[p.method] = (methods[p.method] ?? new Decimal(0)).plus(v); }
  }
  return { day, rows: lines.map((l) => ({ ...l, name: items.find((i) => i.id === l.itemId)?.name ?? l.itemId })).sort((a, b) => a.name.localeCompare(b.name)), billed, collected, methods };
}
