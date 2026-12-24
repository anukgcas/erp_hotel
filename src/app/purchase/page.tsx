import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, Tabs, day, inr } from "@/lib/ui";
import * as pu from "@/modules/purchase";
import * as stock from "@/modules/stock";
import { raiseRequestAction, saveVendorAction, enterInvoiceAction, vendorPaymentAction, clearDuplicateAction, invoiceExceptionAction } from "../actions3";

export const dynamic = "force-dynamic";
const MR = { PENDING_APPROVAL: "amber", APPROVED: "blue", REJECTED: "red", ORDERED: "blue", CLOSED: "green", CANCELLED: "slate" } as const;
const PO = { PENDING_APPROVAL: "amber", APPROVED: "blue", REJECTED: "red", PARTIAL: "amber", RECEIVED: "green", CANCELLED: "slate" } as const;

export default async function Purchase({ searchParams }: { searchParams: Promise<{ tab?: string; err?: string; ok?: string }> }) {
  const u = await pageUser("purchase:view"); const q = await searchParams; const tab = q.tab ?? "requests";
  const tabs: [string, string][] = [["requests", "Requests"], ["orders", "Orders"], ["invoices", "Invoices"], ["payments", "Payments due"], ["vendors", "Vendors"], ["stock", "Stock value"]];
  return (
    <Shell user={u} title="Purchase and stores" err={q.err} ok={q.ok}>
      <Tabs base="/purchase" tabs={tabs} current={tab} />
      {tab === "requests" && await Requests(u)}
      {tab === "orders" && await Orders()}
      {tab === "invoices" && await Invoices(u)}
      {tab === "payments" && await Payments(u)}
      {tab === "vendors" && await Vendors(u)}
      {tab === "stock" && await StockTab()}
    </Shell>
  );
}

async function Requests(u: any) {
  const [mrs, items, depts] = await Promise.all([prisma.materialRequest.findMany({ orderBy: { createdAt: "desc" }, take: 50 }), prisma.item.findMany({ where: { active: true }, include: { unit: true }, orderBy: { name: "asc" } }), prisma.department.findMany({ orderBy: { name: "asc" } })]);
  return (<>
    {can(u, "purchase:request") && (
      <form action={raiseRequestAction} className="card mb-6">
        <h2 className="mb-2 font-semibold">Ask for materials</h2>
        <div className="mb-3 grid gap-3 sm:grid-cols-3">
          <Field label="Department"><select name="departmentId" className="inp"><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
          <Field label="Needed by"><input type="date" name="neededBy" className="inp" /></Field>
          <Field label="Why is it needed"><input name="reason" required className="inp" /></Field>
        </div>
        <details className="mb-3" open><summary className="cursor-pointer text-sm font-medium">Quantities (leave blank for items you do not need)</summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{items.map((i) => <label key={i.id} className="flex items-center justify-between rounded-lg border p-2"><span>{i.name} <span className="text-xs text-slate-400">({i.unit.code})</span></span><input name={`qty_${i.id}`} inputMode="decimal" className="inp !w-24 text-center" aria-label={`Quantity of ${i.name}`} /></label>)}</div></details>
        <button className="btn">Send for approval</button>
      </form>)}
    <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">No.</th><th className="th">Reason</th><th className="th">By</th><th className="th">Status</th></tr></thead><tbody>
      {mrs.length === 0 && <tr><td className="td text-slate-500" colSpan={4}>No requests yet.</td></tr>}
      {mrs.map((m) => <tr key={m.id}><td className="td"><Link className="underline" href={`/purchase/request/${m.id}`}>{m.number}</Link></td><td className="td">{m.reason}</td><td className="td">{m.requestedByName}</td><td className="td"><Badge tone={MR[m.status]}>{m.status.replace("_", " ")}</Badge></td></tr>)}
    </tbody></table></div></>);
}
async function Orders() {
  const pos = await prisma.purchaseOrder.findMany({ include: { vendor: true }, orderBy: { createdAt: "desc" }, take: 50 });
  return pos.length === 0 ? <Empty>No orders yet. Orders are made from an approved request with quotations.</Empty> : (
    <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Order</th><th className="th">Vendor</th><th className="th text-right">Total</th><th className="th">Status</th></tr></thead><tbody>
      {pos.map((p) => <tr key={p.id}><td className="td"><Link className="underline" href={`/purchase/order/${p.id}`}>{p.number}</Link></td><td className="td">{p.vendor.name}</td><td className="td text-right">{inr(p.total)}</td><td className="td"><Badge tone={PO[p.status]}>{p.status.replace("_", " ")}</Badge></td></tr>)}
    </tbody></table></div>);
}
async function Invoices(u: any) {
  const [invs, vendors, pos] = await Promise.all([prisma.vendorInvoice.findMany({ include: { vendor: true }, orderBy: { createdAt: "desc" }, take: 50 }), prisma.vendor.findMany({ where: { active: true }, orderBy: { name: "asc" } }), prisma.purchaseOrder.findMany({ where: { status: { in: ["APPROVED", "PARTIAL", "RECEIVED"] } }, include: { vendor: true } })]);
  return (<>
    {can(u, "purchase:invoice") && (
      <form action={enterInvoiceAction} encType="multipart/form-data" className="card mb-6 grid gap-3 sm:grid-cols-4">
        <h2 className="font-semibold sm:col-span-4">Enter a vendor invoice</h2>
        <Field label="Order it belongs to"><select name="poId" className="inp"><option value="">None (cannot be paid)</option>{pos.map((p) => <option key={p.id} value={p.id}>{p.number} · {p.vendor.name}</option>)}</select></Field>
        <Field label="Vendor"><select name="vendorId" className="inp">{vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
        <Field label="Invoice number"><input name="invoiceNo" required className="inp" /></Field>
        <Field label="Invoice date"><input type="date" name="invoiceDate" required className="inp" /></Field>
        <Field label="Total ₹ (with tax)"><input name="amount" required inputMode="decimal" className="inp" /></Field>
        <Field label="Of which tax ₹"><input name="taxAmount" inputMode="decimal" className="inp" /></Field>
        <Field label="Photo of the invoice"><input type="file" name="bill" accept="image/*" className="inp" /></Field>
        <div className="flex items-end"><button className="btn w-full">Check and save</button></div>
      </form>)}
    <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Invoice</th><th className="th">Vendor</th><th className="th text-right">Amount</th><th className="th">Status</th><th className="th" /></tr></thead><tbody>
      {invs.map((i) => <tr key={i.id}><td className="td">{i.invoiceNo}<br /><span className="text-xs text-slate-500">{day(i.invoiceDate)}</span></td><td className="td">{i.vendor.name}</td><td className="td text-right">{inr(i.amount)}</td>
        <td className="td"><Badge tone={i.status === "MATCHED" ? "green" : i.status === "PAID" ? "green" : "red"}>{i.status}</Badge>{i.matchNote && <div className="text-xs text-red-700">{i.matchNote}</div>}{i.possibleDuplicateOfId && !i.duplicateClearedNote && <div className="text-xs text-red-700">Possible duplicate</div>}</td>
        <td className="td">{can(u, "purchase:invoice") && i.possibleDuplicateOfId && !i.duplicateClearedNote && <form action={clearDuplicateAction} className="flex gap-1"><input type="hidden" name="id" value={i.id} /><input name="note" required placeholder="Why not a duplicate" className="inp !min-h-9 !w-40" /><button className="btn-sec !min-h-9">Clear</button></form>}
          {can(u, "purchase:invoice") && i.status === "MISMATCH" && <form action={invoiceExceptionAction} className="mt-1 flex gap-1"><input type="hidden" name="id" value={i.id} /><input name="reason" required placeholder="Why pay anyway" className="inp !min-h-9 !w-40" /><button className="btn-sec !min-h-9">Ask approval</button></form>}</td></tr>)}
    </tbody></table></div></>);
}
async function Payments(u: any) {
  const due = await pu.paymentsDue();
  const pending = await prisma.vendorPayment.findMany({ where: { status: "PENDING_APPROVAL" }, include: { invoice: { include: { vendor: true } } } });
  return (<>
    {pending.length > 0 && <div className="mb-4"><h2 className="mb-1 font-semibold">Waiting for approval</h2>{pending.map((p) => <div key={p.id} className="card mb-1">{p.number} · {p.invoice.vendor.name} · {inr(p.amount)}</div>)}</div>}
    {due.length === 0 ? <Empty>Nothing is due. Only invoices that agree with the order and goods received appear here.</Empty> : due.map((r) => (
      <div key={r.invoice.id} className="card mb-3"><div className="flex flex-wrap items-center justify-between gap-2"><span><b>{r.invoice.vendor.name}</b> · invoice {r.invoice.invoiceNo} · {inr(r.left)} left · due {day(r.dueDate)}</span>{r.overdue && <Badge tone="red">Overdue</Badge>}</div>
        {can(u, "purchase:pay") && !(r.invoice.possibleDuplicateOfId && !r.invoice.duplicateClearedNote) && <form action={vendorPaymentAction} className="mt-2 grid gap-2 sm:grid-cols-5"><input type="hidden" name="id" value={r.invoice.id} /><Field label="Amount ₹"><input name="amount" defaultValue={r.left.toString()} className="inp" /></Field><Field label="How"><select name="method" className="inp"><option>BANK</option><option>UPI</option><option>CHEQUE</option><option>CASH</option></select></Field><Field label="Reference"><input name="reference" className="inp" /></Field><div className="flex items-end sm:col-span-2"><button className="btn w-full sm:w-auto">Ask for approval to pay</button></div></form>}</div>))}
  </>);
}
async function Vendors(u: any) {
  const vs = await prisma.vendor.findMany({ orderBy: { name: "asc" } });
  const rows = await Promise.all(vs.map(async (v) => ({ v, b: await pu.vendorBalance(v.id) })));
  return (<>
    {can(u, "vendors:manage") && <form action={saveVendorAction} className="card mb-6 grid gap-3 sm:grid-cols-4"><h2 className="font-semibold sm:col-span-4">Add or change a vendor (same code = change)</h2><Field label="Code"><input name="code" required className="inp" /></Field><Field label="Name"><input name="name" required className="inp" /></Field><Field label="Contact person"><input name="contactName" className="inp" /></Field><Field label="Phone"><input name="phone" className="inp" /></Field><Field label="Email"><input name="email" className="inp" /></Field><Field label="GST no."><input name="gstin" className="inp" /></Field><Field label="Pay within (days)"><input name="terms" defaultValue="0" className="inp" /></Field><div className="flex items-end"><button className="btn w-full">Save vendor</button></div></form>}
    <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Vendor</th><th className="th">Phone</th><th className="th">Terms</th><th className="th text-right">We owe</th></tr></thead><tbody>{rows.map(({ v, b }) => <tr key={v.id}><td className="td">{v.name} <span className="text-xs text-slate-400">{v.code}</span></td><td className="td">{v.phone}</td><td className="td">{v.paymentTermsDays} days</td><td className="td text-right">{inr(b.owed)}</td></tr>)}</tbody></table></div></>);
}
async function StockTab() {
  const [sv, low] = await Promise.all([pu.stockValue(), stock.lowStock()]);
  return (<>
    <div className="mb-4 grid gap-3 sm:grid-cols-2"><div className="card"><div className="text-3xl font-bold">{inr(sv.total)}</div><div className="text-slate-500">Value of stock in hand (at average cost)</div></div><div className="card"><div className="text-3xl font-bold">{low.length}</div><div className="text-slate-500">Items below reorder level</div></div></div>
    {low.length > 0 && <div className="card mb-4 border-amber-300 bg-amber-50"><b>Running low:</b> {low.map((l) => `${l.item.name} (${l.qty.toString()} ${l.item.unit.code})`).join(" · ")}</div>}
    <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Item</th><th className="th text-right">In hand</th><th className="th text-right">Cost</th><th className="th text-right">Value</th></tr></thead><tbody>{sv.rows.filter((r) => !r.qty.isZero()).map((r) => <tr key={r.item.id}><td className="td">{r.item.name}</td><td className="td text-right">{r.qty.toString()}</td><td className="td text-right">{inr(r.item.cost)}</td><td className="td text-right">{inr(r.value)}</td></tr>)}</tbody></table></div></>);
}
