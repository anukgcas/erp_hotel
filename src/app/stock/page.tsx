import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Section, when } from "@/lib/ui";
import * as stock from "@/modules/stock";
import { receiveStockAction, sendTransferAction, receiveTransferAction } from "../actions2";

export const dynamic = "force-dynamic";

export default async function Stock({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("stock:view"); const q = await searchParams;
  const items = await prisma.item.findMany({ where: { active: true }, include: { unit: true }, orderBy: { name: "asc" } });
  const rows = await Promise.all(items.map(async (i) => ({ i, w: await stock.onHand(prisma, i.id, "WAREHOUSE"), b: await stock.onHand(prisma, i.id, "BAR"), t: await stock.onHand(prisma, i.id, "TRANSIT") })));
  const transfers = await prisma.stockTransfer.findMany({ where: { status: "SENT" }, include: { lines: true }, orderBy: { sentAt: "desc" } });
  const nm = new Map(items.map((i) => [i.id, i.name]));
  return (
    <Shell user={u} title="Stock" err={q.err} ok={q.ok}>
      <div className="card mb-6 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Item</th><th className="th text-right">Store</th><th className="th text-right">Bar</th><th className="th text-right">On the way</th><th className="th">Unit</th></tr></thead><tbody>{rows.map(({ i, w, b, t }) => <tr key={i.id}><td className="td">{i.name}{Number(w) + Number(b) <= Number(i.reorderLevel) && <> <Badge tone="red">Low</Badge></>}</td><td className="td text-right">{w.toString()}</td><td className="td text-right">{b.toString()}</td><td className="td text-right">{t.toString()}</td><td className="td">{i.unit.code}</td></tr>)}</tbody></table></div>
      {transfers.length > 0 && <Section title="Transfers waiting to be received at the bar">{transfers.map((t) => can(u, "stock:transfer:receive") ? (
        <form key={t.id} action={receiveTransferAction} className="card mb-2"><input type="hidden" name="id" value={t.id} /><b>{t.number}</b> · sent {when(t.sentAt)}<div className="mt-2 grid gap-2 sm:grid-cols-3">{t.lines.map((l) => <Field key={l.id} label={`${nm.get(l.itemId)} (sent ${l.sentQty})`}><input name={`qty_${l.id}`} defaultValue="" required inputMode="decimal" className="inp" placeholder="how many received" /></Field>)}</div><button className="btn mt-2">Confirm received</button></form>) : <div key={t.id} className="card mb-2">{t.number} waiting for the bar to confirm</div>)}</Section>}
      {can(u, "stock:manage") && <Section title="Add stock to the store"><form action={receiveStockAction} className="card grid gap-3 sm:grid-cols-6"><Field label="Item"><select name="itemId" className="inp">{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field><input type="hidden" name="location" value="WAREHOUSE" /><Field label="Quantity"><input name="qty" required inputMode="decimal" className="inp" /></Field><Field label="Why"><select name="reason" className="inp"><option value="RECEIPT">Received from supplier</option><option value="OPENING">Opening balance</option></select></Field><div className="sm:col-span-2"><Field label="Note"><input name="note" className="inp" /></Field></div><div className="flex items-end"><button className="btn w-full">Add</button></div></form></Section>}
      {can(u, "stock:transfer:send") && <Section title="Send to the bar"><form action={sendTransferAction} className="card grid gap-3 sm:grid-cols-5"><Field label="Item"><select name="itemId" className="inp">{items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field><Field label="Quantity"><input name="qty" required inputMode="decimal" className="inp" /></Field><div className="sm:col-span-2"><Field label="Note"><input name="note" className="inp" /></Field></div><div className="flex items-end"><button className="btn w-full">Send</button></div></form></Section>}
    </Shell>
  );
}
