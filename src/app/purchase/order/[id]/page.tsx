import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Section, day, inr } from "@/lib/ui";
import { receiveGoodsAction, enterInvoiceAction, vendorPaymentAction } from "../../../actions3";

export const dynamic = "force-dynamic";

export default async function OrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("purchase:view"); const { id } = await params; const q = await searchParams;
  const po = await prisma.purchaseOrder.findUnique({ where: { id }, include: { vendor: true, lines: true, grns: { include: { lines: true }, orderBy: { createdAt: "asc" } }, invoices: { include: { payments: true } }, request: true } });
  if (!po) notFound();
  const items = new Map((await prisma.item.findMany({ where: { id: { in: po.lines.map((l) => l.itemId) } } })).map((i) => [i.id, i.name]));
  const receiving = po.status === "APPROVED" || po.status === "PARTIAL";
  return (
    <Shell user={u} title={`Order ${po.number} · ${po.vendor.name}`} err={q.err} ok={q.ok}>
      <p className="mb-4"><Link href="/purchase?tab=orders" className="underline">← Orders</Link> <Badge tone={po.status === "RECEIVED" ? "green" : po.status === "REJECTED" ? "red" : "amber"}>{po.status.replace("_", " ")}</Badge> Total {inr(po.total)}{po.request && <> · <Link className="underline" href={`/purchase/request/${po.request.id}`}>{po.request.number}</Link></>}{po.notCheapestReason && <> · Not the cheapest: {po.notCheapestReason}</>}</p>
      {po.status === "PENDING_APPROVAL" && <div className="card mb-4 border-amber-300 bg-amber-50">Waiting for approval. Goods cannot be received until it is approved.</div>}
      <Section title="What was ordered and received">
        {receiving && can(u, "purchase:receive") ? (
          <form action={receiveGoodsAction} className="card"><input type="hidden" name="id" value={id} />
            <p className="mb-2 text-sm text-slate-600">Count the goods and check their quality. Enter what you accept and anything you reject.</p>
            {po.lines.map((l) => <div key={l.id} className="mb-2 grid items-end gap-2 rounded-lg border p-2 sm:grid-cols-5"><div className="sm:col-span-2"><b>{items.get(l.itemId)}</b><br /><span className="text-sm text-slate-500">Ordered {l.qty.toString()} · received {l.receivedQty.toString()} · {inr(l.unitPrice)} each</span></div><Field label="Accept"><input name={`acc_${l.id}`} inputMode="decimal" className="inp" /></Field><Field label="Reject"><input name={`rej_${l.id}`} inputMode="decimal" className="inp" /></Field><Field label="What was wrong"><input name={`note_${l.id}`} className="inp" /></Field></div>)}
            <Field label="Delivery note / remark"><input name="note" className="inp" /></Field><button className="btn mt-3">Record goods received</button></form>
        ) : <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Item</th><th className="th text-right">Ordered</th><th className="th text-right">Received</th><th className="th text-right">Price</th></tr></thead><tbody>{po.lines.map((l) => <tr key={l.id}><td className="td">{items.get(l.itemId)}</td><td className="td text-right">{l.qty.toString()}</td><td className="td text-right">{l.receivedQty.toString()}</td><td className="td text-right">{inr(l.unitPrice)}</td></tr>)}</tbody></table></div>}
        {po.grns.map((g) => <p key={g.id} className="mt-1 text-sm text-slate-500">{g.number} by {g.receivedByName} on {day(g.createdAt)}{g.lines.some((l) => Number(l.rejectedQty) > 0) ? " · some goods rejected" : ""}</p>)}
      </Section>
      <Section title="Vendor invoices">
        {po.invoices.map((i) => <div key={i.id} className="card mb-2"><div className="flex flex-wrap items-center justify-between gap-2"><span>{i.invoiceNo} · {inr(i.amount)} <Badge tone={i.status === "MISMATCH" ? "red" : "green"}>{i.status}</Badge></span>{i.matchNote && <span className="text-sm text-red-700">{i.matchNote}</span>}</div>
          {i.status === "MATCHED" && can(u, "purchase:pay") && <form action={vendorPaymentAction} className="mt-2 grid gap-2 sm:grid-cols-5"><input type="hidden" name="id" value={i.id} /><input type="hidden" name="back" value={`/purchase/order/${id}`} /><Field label="Amount ₹"><input name="amount" defaultValue={i.amount.toString()} className="inp" /></Field><Field label="How"><select name="method" className="inp"><option>BANK</option><option>UPI</option><option>CHEQUE</option><option>CASH</option></select></Field><Field label="Reference"><input name="reference" className="inp" /></Field><div className="flex items-end sm:col-span-2"><button className="btn">Ask approval to pay</button></div></form>}</div>)}
        {can(u, "purchase:invoice") && po.grns.length > 0 && <form action={enterInvoiceAction} encType="multipart/form-data" className="card grid gap-3 sm:grid-cols-4"><input type="hidden" name="poId" value={id} /><input type="hidden" name="vendorId" value={po.vendorId} /><Field label="Invoice number"><input name="invoiceNo" required className="inp" /></Field><Field label="Date"><input type="date" name="invoiceDate" required className="inp" /></Field><Field label="Total ₹ with tax"><input name="amount" required inputMode="decimal" className="inp" /></Field><Field label="Tax ₹"><input name="taxAmount" inputMode="decimal" className="inp" /></Field><Field label="Photo"><input type="file" name="bill" accept="image/*" className="inp" /></Field><div className="flex items-end"><button className="btn w-full">Check and save</button></div></form>}
      </Section>
    </Shell>
  );
}
