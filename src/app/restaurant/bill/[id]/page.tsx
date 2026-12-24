import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, PayFields, Section, inr } from "@/lib/ui";
import * as rest from "@/modules/restaurant";
import { attachGuestAction, redeemOfferAction } from "../../../actions4";
import { settleBillAction, postToRoomAction, billDiscountAction, moveBillAction, mergeBillAction, cancelOrderRequestAction } from "../../../actions2";

export const dynamic = "force-dynamic";

export default async function BillPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("rest:order"); const { id } = await params; const q = await searchParams;
  if (!(await prisma.bill.findUnique({ where: { id } }))) notFound();
  const s = await rest.billSummary(prisma, id);
  const back = s.bill.outlet === "BAR" ? "/bar" : "/restaurant";
  const open = s.bill.status === "OPEN";
  const [tables, otherBills, stays] = open ? await Promise.all([
    prisma.diningTable.findMany({ where: { outlet: s.bill.outlet, active: true }, orderBy: { name: "asc" } }),
    prisma.bill.findMany({ where: { outlet: s.bill.outlet, status: "OPEN", id: { not: id } }, include: { table: true } }),
    prisma.booking.findMany({ where: { status: "CHECKED_IN" }, include: { rooms: { include: { room: true } }, guest: true } }),
  ]) : [[], [], []];
  return (
    <Shell user={u} title={`Bill ${s.bill.number} · ${s.bill.table?.name ?? "counter"}`} err={q.err} ok={q.ok}>
      {can(u, "crm:manage") && (
        <div className="card mb-4 grid gap-3 lg:grid-cols-2">
          {s.bill.guestId ? <div>Guest on this bill: <Link className="underline" href={`/crm/guest/${s.bill.guestId}`}>open guest</Link></div> : <form action={attachGuestAction} className="grid gap-2 sm:grid-cols-3"><input type="hidden" name="billId" value={s.bill.id} /><input name="phone" required placeholder="Guest phone" className="inp" /><input name="name" placeholder="Name (new guest)" className="inp" /><button className="btn-sec">Link guest</button></form>}
          {s.bill.guestId && <form action={redeemOfferAction} className="flex gap-2"><input type="hidden" name="billId" value={s.bill.id} /><input type="hidden" name="back" value={`/restaurant/bill/${s.bill.id}`} /><input name="code" required placeholder="Offer code" className="inp" /><button className="btn-sec">Use offer</button></form>}
        </div>
      )}
      <p className="mb-4"><Link href={back} className="underline">← Back</Link> <Badge tone={open ? "amber" : "green"}>{s.bill.status.replace("_", " ")}</Badge></p>
      <div className="card mb-4 overflow-x-auto p-0"><table className="w-full"><tbody>
        {s.bill.orders.map((o) => o.lines.map((l) => <tr key={l.id} className={o.status === "CANCELLED" ? "text-slate-300 line-through" : ""}><td className="td">{o.number}</td><td className="td">{l.qty} × {l.name}</td><td className="td text-right">{inr(Number(l.unitPrice) * l.qty)}</td><td className="td">{open && o.status !== "CANCELLED" && o.status !== "PENDING_CONFIRM" && <form action={cancelOrderRequestAction} className="flex gap-1"><input type="hidden" name="id" value={o.id} /><input type="hidden" name="back" value={`/restaurant/bill/${id}`} /><input name="reason" required placeholder="Why cancel?" className="inp !min-h-9 !w-32" /><button className="btn-sec !min-h-9 !px-2 text-sm">Cancel order</button></form>}</td></tr>))}
        {s.adjustments !== undefined && Number(s.adjustments) !== 0 && <tr><td className="td" colSpan={2}>Approved discount</td><td className="td text-right">{inr(s.adjustments)}</td><td /></tr>}
      </tbody></table></div>
      <p className="mb-1">Items {inr(s.net)} · Tax {inr(s.tax)}</p>
      <p className="mb-1 text-2xl font-bold">Total {inr(s.total)}</p>
      <p className="mb-4">Paid {inr(s.paid)} · Due {inr(s.due)}{s.unconfirmed > 0 ? ` · ${s.unconfirmed} order(s) still waiting to be confirmed` : ""}</p>
      {open && can(u, "pay:take") && (
        <Section title="Take payment (split between methods if needed)"><form action={settleBillAction} className="card"><input type="hidden" name="id" value={id} /><PayFields /><div className="mt-2"><PayFields prefix="b_" label="Second payment" /></div><button className="btn mt-3">Settle bill</button></form></Section>)}
      {open && s.bill.outlet === "REST" && (
        <Section title="Hotel guest: put it on the room bill"><form action={postToRoomAction} className="card flex flex-wrap items-end gap-3"><input type="hidden" name="id" value={id} /><Field label="Room"><select name="roomId" className="inp">{(stays as any[]).flatMap((b) => b.rooms.filter((r: any) => r.active).map((r: any) => <option key={r.roomId} value={r.roomId}>{r.room.number} · {b.guest.name}</option>))}</select></Field><button className="btn-sec">Post to room</button></form></Section>)}
      {open && (<div className="grid gap-4 lg:grid-cols-3">
        <form action={billDiscountAction} className="card space-y-2"><h3 className="font-semibold">Discount (needs approval)</h3><input type="hidden" name="id" value={id} /><Field label="Amount ₹"><input name="amount" required inputMode="decimal" className="inp" /></Field><Field label="Reason"><input name="reason" required className="inp" /></Field><button className="btn-sec">Send for approval</button></form>
        <form action={moveBillAction} className="card space-y-2"><h3 className="font-semibold">Move to another table</h3><input type="hidden" name="id" value={id} /><select name="tableId" className="inp">{tables.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select><button className="btn-sec">Move</button></form>
        <form action={mergeBillAction} className="card space-y-2"><h3 className="font-semibold">Merge another bill into this one</h3><input type="hidden" name="intoId" value={id} /><select name="fromId" className="inp">{otherBills.map((b) => <option key={b.id} value={b.id}>{b.number} · {b.table?.name}</option>)}</select><button className="btn-sec">Merge</button></form>
      </div>)}
    </Shell>
  );
}
