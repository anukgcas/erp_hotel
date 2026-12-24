import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { OutletPage } from "@/lib/outlet";
import { Field } from "@/lib/shell";
import { Section, inr, when } from "@/lib/ui";
import * as bar from "@/modules/bar";
import * as stock from "@/modules/stock";
import { openBarDayAction, closeBarDayAction, barAdjustmentAction, liquorSpecAction } from "../actions2";

export const dynamic = "force-dynamic";

export default async function BarPage({ searchParams }: { searchParams: Promise<{ table?: string; err?: string; ok?: string; report?: string }> }) {
  const u = await pageUser("bar:operate"); const q = await searchParams;
  const day = await bar.currentBarDay();
  const items = await bar.trackedItems();
  const lastClosed = await prisma.barDay.findFirst({ where: { status: "CLOSED" }, orderBy: { closedAt: "desc" } });
  const rep = lastClosed ? await bar.barReport(lastClosed.id) : null;
  const onhand = await Promise.all(items.map(async (i) => ({ i, n: await stock.onHand(prisma, i.item.id, "BAR") })));
  const count = (kind: "open" | "close") => (
    <form action={kind === "open" ? openBarDayAction : closeBarDayAction} className="card mb-4">
      {day && kind === "close" && <input type="hidden" name="id" value={day.id} />}
      <h2 className="mb-1 font-semibold">{kind === "open" ? "Start of day: count the bar" : "End of day: count the bar"}</h2>
      <p className="mb-3 text-sm text-slate-500">{kind === "close" ? "Count honestly; the expected figure is not shown." : "Sealed bottles/cans, plus the weight in grams of each open bottle."}</p>
      <div className="grid gap-3 sm:grid-cols-2">{items.map(({ item, spec }) => (
        <div key={item.id} className="rounded-lg border p-3"><b>{item.name}</b>
          <div className="mt-2 grid grid-cols-2 gap-2"><Field label="Sealed"><input name={`sealed_${item.id}`} inputMode="numeric" defaultValue="0" className="inp" /></Field>
            {spec ? <Field label="Open bottle weights (g), space between"><input name={`open_${item.id}`} className="inp" placeholder="e.g. 700 820" /></Field> : <div className="text-xs text-slate-400">Counted in units{item.isLiquor ? "; set bottle details below to weigh" : ""}</div>}</div></div>))}</div>
      <button className="btn mt-3">{kind === "open" ? "Open the bar day" : "Close the bar day"}</button>
    </form>);
  return (
    <>
      <OutletPage user={u} outlet="BAR" table={q.table} err={q.err} ok={q.ok} />
      <div className="mx-auto max-w-5xl px-4 pb-10 md:ml-60 md:max-w-none md:px-8">
        <Section title={day ? `Bar day open since ${when(day.openedAt)}` : "Bar day is not open: drinks cannot be served"}>
          {!day && can(u, "bar:count") && count("open")}
          {day && can(u, "bar:count") && count("close")}
          <p className="text-sm text-slate-600">Bar stock now: {onhand.map((o) => `${o.i.item.name} ${o.n.toString()}`).join(" · ")}</p>
        </Section>
        <Section title="Free drink or wastage (needs approval)"><form action={barAdjustmentAction} className="card grid gap-3 sm:grid-cols-5"><Field label="Type"><select name="kind" className="inp"><option value="FREE">Free drink</option><option value="WASTAGE">Wastage / spill</option></select></Field><Field label="Item"><select name="itemId" className="inp">{items.map((i) => <option key={i.item.id} value={i.item.id}>{i.item.name}</option>)}</select></Field><Field label="Quantity (ml or units)"><input name="qty" required inputMode="decimal" className="inp" /></Field><Field label="Reason"><input name="reason" required className="inp" /></Field><div className="flex items-end"><button className="btn-sec w-full">Send</button></div></form></Section>
        {rep && <Section title={`Last closed day: what the sales say vs what the weights say`}>
          <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Item</th><th className="th text-right">Opening</th><th className="th text-right">Sold</th><th className="th text-right">Free/waste</th><th className="th text-right">Expected</th><th className="th text-right">Counted</th><th className="th text-right">Difference</th></tr></thead><tbody>{rep.rows.map((r) => <tr key={r.id.toString()}><td className="td">{r.name}</td><td className="td text-right">{r.opening.toString()}</td><td className="td text-right">{r.sold.toString()}</td><td className="td text-right">{r.freeOut.toString()}</td><td className="td text-right">{r.expected.toString()}</td><td className="td text-right">{r.counted.toString()}</td><td className={`td text-right font-bold ${Number(r.variance) !== 0 ? "text-red-700" : ""}`}>{r.variance.toString()}</td></tr>)}</tbody></table></div>
          <p className="mt-2 text-sm">Billed {inr(rep.billed)} · collected {inr(rep.collected)}</p></Section>}
        {can(u, "bar:supervise") && <Section title="Bottle details (for weighing)"><form action={liquorSpecAction} className="card grid gap-3 sm:grid-cols-5"><Field label="Item"><select name="itemId" className="inp">{items.map((i) => <option key={i.item.id} value={i.item.id}>{i.item.name}</option>)}</select></Field><Field label="Bottle size ml"><input name="size" defaultValue="750" className="inp" /></Field><Field label="Empty bottle weight g"><input name="empty" required className="inp" /></Field><Field label="Density g/ml"><input name="density" defaultValue="0.95" className="inp" /></Field><div className="flex items-end"><button className="btn-sec w-full">Save</button></div></form></Section>}
      </div>
    </>
  );
}
