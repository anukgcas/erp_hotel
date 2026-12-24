import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { fmt } from "@/core/money";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { saveRoomAction, saveRoomTypeAction } from "../actions";

export default async function Rooms({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("rooms:view"); const { err, ok } = await searchParams;
  const [types, rooms] = await Promise.all([prisma.roomType.findMany({ orderBy: { code: "asc" } }), prisma.room.findMany({ include: { type: true }, orderBy: { number: "asc" } })]);
  const manage = can(u, "rooms:manage");
  return (
    <Shell user={u} title={`Rooms (${rooms.length})`} err={err} ok={ok}>
      <div className="mb-6 grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-8">
        {rooms.map((r) => <div key={r.id} className={`rounded-lg border p-3 text-center ${r.active ? "bg-white" : "bg-slate-100 text-slate-400"}`}><div className="text-lg font-bold">{r.number}</div><div className="text-xs">{r.type.code}</div></div>)}
      </div>
      <h2 className="mb-2 font-semibold">Room types</h2>
      <div className="card mb-6 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Code</th><th className="th">Name</th><th className="th">Base rate (₹)</th><th className="th">Sleeps</th></tr></thead><tbody>
        {types.map((t) => <tr key={t.id}><td className="td">{t.code}</td><td className="td">{t.name}</td><td className="td">{fmt(t.baseRate.toString())}</td><td className="td">{t.capacity}</td></tr>)}
      </tbody></table></div>
      {manage && (<>
        <form action={saveRoomTypeAction} className="card mb-6 grid gap-3 sm:grid-cols-5">
          <Field label="Code"><input name="code" required className="inp" /></Field><Field label="Name"><input name="name" required className="inp" /></Field>
          <Field label="Base rate ₹"><input name="baseRate" inputMode="decimal" required className="inp" /></Field><Field label="Sleeps"><input name="capacity" defaultValue="2" className="inp" /></Field>
          <div className="flex items-end"><button className="btn w-full">Save room type</button></div>
          <p className="text-xs text-slate-400 sm:col-span-5">Using an existing code updates that type. Seasonal and company prices arrive with Front Office in Stage 2.</p>
        </form>
        <form action={saveRoomAction} className="card grid gap-3 sm:grid-cols-6">
          <Field label="Room no."><input name="number" required className="inp" /></Field><Field label="Floor"><input name="floor" defaultValue="1" className="inp" /></Field>
          <Field label="Type"><select name="typeCode" className="inp">{types.map((t) => <option key={t.id} value={t.code}>{t.code}</option>)}</select></Field>
          <Field label="In use"><select name="active" className="inp"><option value="yes">Yes</option><option value="no">No (retired)</option></select></Field>
          <Field label="Notes"><input name="notes" className="inp" /></Field>
          <div className="flex items-end"><button className="btn w-full">Save room</button></div>
          <p className="text-xs text-slate-400 sm:col-span-6">Rooms are never deleted; mark one &quot;No&quot; to retire it. Using an existing room number updates it.</p>
        </form>
      </>)}
    </Shell>
  );
}
