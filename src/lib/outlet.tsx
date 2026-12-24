import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import type { SessionUser } from "@/core/auth";
import { Shell, Field } from "./shell";
import { Badge, inr } from "./ui";
import * as rest from "@/modules/restaurant";
import { staffOrderAction, confirmOrderAction, rejectPendingAction, requestBillAction, toggleSoldOutAction } from "@/app/actions2";

// Shared by the restaurant and the bar: tables, waiting guest orders, and one tap order entry.
export async function OutletPage({ user, outlet, table, err, ok }: { user: SessionUser; outlet: "REST" | "BAR"; table?: string; err?: string; ok?: string }) {
  const back = outlet === "BAR" ? "/bar" : "/restaurant";
  const [tables, menu, waiting, rooms] = await Promise.all([
    rest.tableStatuses(outlet),
    prisma.menuItem.findMany({ where: { outlet, active: true }, orderBy: [{ category: "asc" }, { name: "asc" }] }),
    prisma.order.findMany({ where: { outlet, status: "PENDING_CONFIRM" }, include: { lines: true, table: true }, orderBy: { createdAt: "asc" } }),
    outlet === "REST" ? prisma.booking.findMany({ where: { status: "CHECKED_IN" }, include: { rooms: { include: { room: true } } } }) : Promise.resolve([]),
  ]);
  const sel = tables.find((t) => t.table.id === table);
  const cats = [...new Set(menu.map((m) => m.category))];
  const tone = { FREE: "bg-white", OCCUPIED: "bg-blue-100 border-blue-300", BILL: "bg-amber-100 border-amber-400", RESERVED: "bg-slate-200" } as const;
  return (
    <Shell user={user} title={outlet === "BAR" ? "Bar" : "Rooftop restaurant"} err={err} ok={ok}>
      {waiting.length > 0 && (
        <section className="mb-6"><h2 className="mb-2 font-semibold text-amber-700">Guest orders waiting for you ({waiting.length})</h2>
          {waiting.map((o) => (
            <div key={o.id} className="card mb-2 border-amber-300 bg-amber-50"><b>{o.table?.name ?? "Room order"}</b> · {o.number}<ul className="text-sm">{o.lines.map((l) => <li key={l.id}>{l.qty} × {l.name}</li>)}</ul>{o.guestNote && <p className="text-sm italic">“{o.guestNote}”</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                <form action={confirmOrderAction} className="flex items-center gap-2"><input type="hidden" name="id" value={o.id} /><input type="hidden" name="back" value={back} />{outlet === "BAR" || o.lines.length ? <label className="text-sm"><input type="checkbox" name="age" value="yes" /> Age checked</label> : null}<button className="btn">Confirm and send</button></form>
                <form action={rejectPendingAction}><input type="hidden" name="id" value={o.id} /><input type="hidden" name="back" value={back} /><button className="btn-sec">Remove</button></form>
              </div></div>))}
        </section>)}
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {tables.map(({ table: t, status, billId }) => (
          <Link key={t.id} href={`${back}?table=${t.id}`} className={`rounded-xl border-2 p-4 text-center ${tone[status as keyof typeof tone]} ${sel?.table.id === t.id ? "ring-4 ring-slate-900" : ""}`}><div className="text-2xl font-bold">{t.name}</div><div className="text-xs">{status === "BILL" ? "Bill asked" : status.toLowerCase()}</div></Link>))}
      </div>
      {sel && (
        <section className="card">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h2 className="text-xl font-bold">{sel.table.name}</h2>
            {sel.billId && <div className="flex gap-2"><form action={requestBillAction}><input type="hidden" name="id" value={sel.billId} /><input type="hidden" name="back" value={`${back}?table=${sel.table.id}`} /><button className="btn-sec">Guest asked for bill</button></form><Link className="btn" href={`/restaurant/bill/${sel.billId}`}>Open bill</Link></div>}</div>
          <form action={staffOrderAction}>
            <input type="hidden" name="outlet" value={outlet} /><input type="hidden" name="tableId" value={sel.table.id} />
            {cats.map((c) => (<div key={c} className="mb-3"><h3 className="mb-1 text-sm font-semibold uppercase text-slate-500">{c}</h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{menu.filter((m) => m.category === c).map((m) => (
                <div key={m.id} className={`flex items-center justify-between rounded-lg border p-2 ${m.soldOut ? "bg-slate-100 text-slate-400" : ""}`}><span>{m.name}<br /><span className="text-sm">{inr(m.price)}{m.soldOut ? " · sold out" : ""}</span></span>
                  <input name={`qty_${m.id}`} type="number" min="0" max="20" defaultValue="0" disabled={m.soldOut} className="inp !w-20 text-center text-lg" aria-label={`Quantity of ${m.name}`} /></div>))}</div></div>))}
            {outlet === "BAR" && <label className="mb-3 block"><input type="checkbox" name="age" value="yes" /> I checked the guest&apos;s age / ID</label>}
            <button className="btn w-full text-xl sm:w-auto">Send order</button>
          </form>
        </section>)}
      {can(user, "rest:order") && <details className="mt-6"><summary className="cursor-pointer text-sm underline">Mark an item sold out</summary><div className="mt-2 flex flex-wrap gap-2">{menu.map((m) => <form key={m.id} action={toggleSoldOutAction}><input type="hidden" name="id" value={m.id} /><input type="hidden" name="back" value={back} /><input type="hidden" name="soldOut" value={m.soldOut ? "no" : "yes"} /><button className={m.soldOut ? "btn-danger !min-h-10" : "btn-sec !min-h-10"}>{m.name}</button></form>)}</div></details>}
    </Shell>
  );
}
