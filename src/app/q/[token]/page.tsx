import { prisma } from "@/core/db";
import { inr } from "@/lib/ui";
import { guestOrderAction } from "../../actions2";

export const dynamic = "force-dynamic";

// Public page a guest reaches by scanning the QR code on a table or in a room. No login.
export default async function Guest({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ err?: string; ok?: string }> }) {
  const { token } = await params; const q = await searchParams;
  const qr = await prisma.qrToken.findUnique({ where: { token } });
  if (!qr || !qr.active) return <main className="p-6 text-center text-lg">This QR code is not active. Please ask the staff.</main>;
  const table = qr.tableId ? await prisma.diningTable.findUnique({ where: { id: qr.tableId } }) : null;
  const room = qr.roomId ? await prisma.room.findUnique({ where: { id: qr.roomId } }) : null;
  const outlet = table?.outlet ?? "REST";
  const menu = await prisma.menuItem.findMany({ where: { outlet, active: true, soldOut: false }, orderBy: [{ category: "asc" }, { name: "asc" }] });
  const cats = [...new Set(menu.map((m) => m.category))];
  return (
    <main className="mx-auto max-w-xl p-4">
      <h1 className="mb-1 text-2xl font-bold">{outlet === "BAR" ? "Shooters Bar" : "Rooftop Restaurant"}</h1>
      <p className="mb-4 text-slate-600">{table ? `Table ${table.name}` : `Room ${room?.number}`} · staff will confirm your order</p>
      {q.ok && <div className="mb-4 rounded-lg border border-green-300 bg-green-50 p-3 text-green-800">{q.ok}</div>}
      {q.err && <div role="alert" className="mb-4 rounded-lg border border-red-300 bg-red-50 p-3 text-red-800">{q.err}</div>}
      <form action={guestOrderAction}>
        <input type="hidden" name="token" value={token} />
        {cats.map((c) => <section key={c} className="mb-4"><h2 className="mb-1 text-sm font-semibold uppercase text-slate-500">{c}</h2>
          {menu.filter((m) => m.category === c).map((m) => <div key={m.id} className="mb-2 flex items-center justify-between rounded-xl border bg-white p-3"><span>{m.name}<br /><span className="text-slate-500">{inr(m.price)}</span></span><input name={`qty_${m.id}`} type="number" min="0" max="20" defaultValue="0" className="inp !w-20 text-center text-lg" aria-label={`How many ${m.name}`} /></div>)}</section>)}
        <input name="note" maxLength={200} placeholder="Anything we should know? (optional)" className="inp mb-3" />
        <button className="btn w-full text-xl">Send order</button>
      </form>
    </main>
  );
}
