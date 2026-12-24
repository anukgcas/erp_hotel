import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell } from "@/lib/shell";
import { when } from "@/lib/ui";
import { orderStatusAction } from "../../actions2";

export const dynamic = "force-dynamic";
const NEXT = { RECEIVED: ["PREPARING", "Start cooking"], PREPARING: ["READY", "Ready"], READY: ["SERVED", "Served"] } as const;

export default async function Kds({ params }: { params: Promise<{ outlet: string }> }) {
  const u = await pageUser("kds:view"); const outlet = (await params).outlet === "BAR" ? "BAR" : "REST";
  const orders = await prisma.order.findMany({ where: { outlet, status: { in: ["RECEIVED", "PREPARING", "READY"] } }, include: { lines: true, table: true }, orderBy: { confirmedAt: "asc" } });
  return (
    <Shell user={u} title={outlet === "BAR" ? "Bar screen" : "Kitchen screen"}>
      <meta httpEquiv="refresh" content="15" />
      {orders.length === 0 && <div className="card text-slate-500">No orders waiting.</div>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {orders.map((o) => { const n = NEXT[o.status as keyof typeof NEXT]; return (
          <div key={o.id} className={`card ${o.status === "READY" ? "border-green-500 bg-green-50" : o.status === "PREPARING" ? "border-blue-400" : "border-amber-400"}`}>
            <div className="flex justify-between"><b className="text-xl">{o.table?.name ?? "Room"}</b><span className="text-sm text-slate-500">{o.number} · {when(o.confirmedAt)}</span></div>
            <ul className="my-2 text-lg">{o.lines.map((l) => <li key={l.id}>{l.qty} × {l.name}{l.note ? ` (${l.note})` : ""}</li>)}</ul>
            {o.guestNote && <p className="text-sm italic">“{o.guestNote}”</p>}
            <form action={orderStatusAction}><input type="hidden" name="id" value={o.id} /><input type="hidden" name="to" value={n[0]} /><input type="hidden" name="back" value={`/kds/${outlet}`} /><button className="btn w-full text-lg">{n[1]}</button></form>
          </div>); })}
      </div>
    </Shell>
  );
}
