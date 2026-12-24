import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Section, inr } from "@/lib/ui";
import * as pu from "@/modules/purchase";
import { recordQuotationAction, createPoAction, issueStockAction } from "../../../actions3";

export const dynamic = "force-dynamic";

export default async function RequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("purchase:view"); const { id } = await params; const q = await searchParams;
  if (!(await prisma.materialRequest.findUnique({ where: { id } }))) notFound();
  const c = await pu.compareQuotations(id); const mr = c.request;
  const [items, vendors, pos] = await Promise.all([prisma.item.findMany({ where: { id: { in: mr.lines.map((l) => l.itemId) } } }), prisma.vendor.findMany({ where: { active: true }, orderBy: { name: "asc" } }), prisma.purchaseOrder.findMany({ where: { requestId: id }, include: { vendor: true } })]);
  const nm = new Map(items.map((i) => [i.id, i.name]));
  const ok = mr.status === "APPROVED" || mr.status === "ORDERED";
  const free = vendors.filter((v) => !c.quotes.some((x) => x.vendorId === v.id));
  return (
    <Shell user={u} title={`Request ${mr.number}`} err={q.err} ok={q.ok}>
      <p className="mb-4"><Link href="/purchase" className="underline">← Purchase</Link> <Badge tone={ok ? "blue" : mr.status === "REJECTED" ? "red" : "amber"}>{mr.status.replace("_", " ")}</Badge> {mr.requestedByName}: {mr.reason}</p>
      <Section title="Items asked for">
        <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Item</th><th className="th text-right">Asked</th><th className="th text-right">Issued</th>{c.quotes.map((x) => <th key={x.id} className="th text-right">{x.vendor.name}</th>)}</tr></thead><tbody>
          {mr.lines.map((l, i) => <tr key={l.id}><td className="td">{nm.get(l.itemId)}</td><td className="td text-right">{l.qty.toString()}</td><td className="td text-right">{l.issuedQty.toString()}</td>{c.rows[i].prices.map((p, j) => { const min = c.rows[i].prices.filter(Boolean).reduce((a, b) => (b!.lt(a!) ? b : a), c.rows[i].prices.find(Boolean)); return <td key={j} className={`td text-right ${p && min && p.eq(min) && c.quotes.length > 1 ? "font-bold text-green-700" : ""}`}>{p ? inr(p) : "—"}</td>; })}</tr>)}
          {c.totals.length > 0 && <tr className="bg-slate-50 font-semibold"><td className="td" colSpan={3}>Total</td>{c.totals.map((t) => <td key={t.quotationId} className="td text-right">{t.complete ? inr(t.total) : "incomplete"}{t.quotationId === c.cheapestQuotationId ? " ✓ lowest" : ""}</td>)}</tr>}
        </tbody></table></div>
      </Section>
      {ok && can(u, "purchase:buy") && (<>
        {free.length > 0 && <Section title="Record a vendor's quotation"><form action={recordQuotationAction} className="card"><input type="hidden" name="id" value={id} /><div className="mb-3 grid gap-3 sm:grid-cols-3"><Field label="Vendor"><select name="vendorId" className="inp">{free.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field><Field label="Their reference"><input name="reference" className="inp" /></Field></div><div className="mb-3 grid gap-2 sm:grid-cols-3">{mr.lines.map((l) => <Field key={l.id} label={`${nm.get(l.itemId)} price per unit ₹`}><input name={`price_${l.itemId}`} inputMode="decimal" className="inp" /></Field>)}</div><button className="btn">Save quotation</button></form></Section>}
        {c.quotes.length > 0 && <Section title="Make the purchase order"><form action={createPoAction} className="card grid gap-3 sm:grid-cols-4"><input type="hidden" name="id" value={id} /><Field label="Choose vendor"><select name="quotationId" className="inp">{c.totals.map((t) => <option key={t.quotationId} value={t.quotationId}>{t.vendor} · {t.complete ? inr(t.total) : "incomplete"}</option>)}</select></Field><Field label="Expected on"><input type="date" name="expectedAt" className="inp" /></Field><div className="sm:col-span-2"><Field label="Reason (needed if not the lowest)"><input name="reason" className="inp" /></Field></div><div><button className="btn">Send order for approval</button></div></form></Section>}
      </>)}
      {pos.length > 0 && <Section title="Orders">{pos.map((p) => <div key={p.id} className="card mb-1"><Link className="underline" href={`/purchase/order/${p.id}`}>{p.number}</Link> · {p.vendor.name} · {inr(p.total)} · {p.status}</div>)}</Section>}
      {ok && can(u, "purchase:receive") && (
        <Section title="Issue stock to the department"><form action={issueStockAction} className="card"><input type="hidden" name="id" value={id} /><div className="mb-3 grid gap-2 sm:grid-cols-3">{mr.lines.map((l) => <Field key={l.id} label={`${nm.get(l.itemId)} (left to issue ${l.qty.minus(l.issuedQty).toString()})`}><input name={`iq_${l.id}`} inputMode="decimal" className="inp" /></Field>)}</div><button className="btn-sec">Issue</button></form></Section>)}
    </Shell>
  );
}
