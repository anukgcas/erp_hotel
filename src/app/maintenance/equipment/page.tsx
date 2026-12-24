import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { todayStr } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, Section, day, inr } from "@/lib/ui";
import * as mt from "@/modules/maintenance";
import { saveEquipmentAction, addScheduleAction, saveAmcAction, runMaintJobsAction } from "../../actions3";

export const dynamic = "force-dynamic";

export default async function Equipment({ searchParams }: { searchParams: Promise<{ id?: string; err?: string; ok?: string }> }) {
  const u = await pageUser("maint:equipment"); const q = await searchParams; const manage = true;
  const today = todayStr(); const from = today.slice(0, 4) + "-01-01";
  const [eqs, depts, faults, rec, cost, hist] = await Promise.all([prisma.equipment.findMany({ where: { active: true }, include: { amcs: true, schedules: true }, orderBy: { name: "asc" } }), prisma.department.findMany({ orderBy: { name: "asc" } }), mt.openFaults(), mt.recurringFaults(), mt.costReport(from, today), q.id ? mt.equipmentHistory(q.id) : null]);
  return (
    <Shell user={u} title="Equipment, servicing and faults" err={q.err} ok={q.ok}>
      <p className="mb-4"><Link href="/maintenance" className="underline">← Tickets</Link></p>
      {rec.length > 0 && <div className="card mb-4 border-amber-300 bg-amber-50"><b>Repeat faults:</b> {rec.map((r) => `${r.label} (${r.count}×)`).join(" · ")}</div>}
      <Section title={`Open faults (${faults.length})`}>
        {faults.length === 0 ? <Empty>No open faults.</Empty> : <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Fault</th><th className="th">Where</th><th className="th">Who has it</th><th className="th text-right">Waiting</th></tr></thead><tbody>{faults.map((f) => <tr key={f.ticket.id} className={f.ticket.escalationLevel > 0 ? "bg-red-50" : ""}><td className="td"><Link className="underline" href="/maintenance">{f.ticket.title}</Link> <Badge tone="amber">{f.ticket.status}</Badge>{f.ticket.escalationLevel > 0 && <Badge tone="red">escalated</Badge>}</td><td className="td">{f.ticket.room ? `Room ${f.ticket.room.number}` : f.ticket.location}</td><td className="td">{f.assignee ?? "Nobody yet"}</td><td className="td text-right">{f.waitingHours >= 48 ? `${Math.floor(f.waitingHours / 24)} days` : `${f.waitingHours} h`}</td></tr>)}</tbody></table></div>}
      </Section>
      <Section title="Equipment register">
        <div className="card mb-4 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Equipment</th><th className="th">Where</th><th className="th">Warranty</th><th className="th">Contract ends</th><th className="th">Next service</th></tr></thead><tbody>
          {eqs.map((e) => { const amc = e.amcs.sort((a, b) => +b.endDate - +a.endDate)[0]; const next = e.schedules.filter((s) => s.active).sort((a, b) => +a.nextDue - +b.nextDue)[0]; return <tr key={e.id}><td className="td"><Link className="underline" href={`/maintenance/equipment?id=${e.id}`}>{e.name}</Link> <span className="text-xs text-slate-400">{e.code}</span></td><td className="td">{e.location}</td><td className="td">{e.warrantyUntil ? day(e.warrantyUntil) : "—"}</td><td className="td">{amc ? day(amc.endDate) : "—"}</td><td className="td">{next ? `${next.title}: ${day(next.nextDue)}` : "—"}</td></tr>; })}
          {eqs.length === 0 && <tr><td className="td text-slate-500" colSpan={5}>No equipment yet.</td></tr>}</tbody></table></div>
        {hist && <div className="card mb-4"><h3 className="font-semibold">{hist.equipment.name} {hist.underWarranty && <Badge tone="green">under warranty</Badge>}</h3><p className="text-sm text-slate-500">Spent on repairs: {inr(hist.spent)} · {hist.tickets.length} faults</p>{hist.tickets.map((t) => <div key={t.id} className="border-b py-1 text-sm">{day(t.createdAt)} · {t.title} · {t.status}{t.cost ? ` · ${inr(t.cost)}` : ""}</div>)}</div>}
      </Section>
      <Section title={`Repair cost this year (${inr(cost.total)})`}>
        <div className="grid gap-3 sm:grid-cols-2"><div className="card"><h3 className="font-semibold">By equipment</h3>{cost.byEquipment.map((r) => <div key={r.id} className="flex justify-between"><span>{r.name}</span><span>{inr(r.amount)}</span></div>)}</div><div className="card"><h3 className="font-semibold">By department</h3>{cost.byDepartment.map((r) => <div key={r.id} className="flex justify-between"><span>{r.name}</span><span>{inr(r.amount)}</span></div>)}</div></div>
      </Section>
      {manage && <div className="grid gap-4 lg:grid-cols-3">
        <form action={saveEquipmentAction} className="card grid gap-2"><h2 className="font-semibold">Add equipment (same code = change)</h2><input name="code" placeholder="Code" required className="inp" /><input name="name" placeholder="Name" required className="inp" /><input name="location" placeholder="Where" className="inp" /><select name="departmentId" className="inp"><option value="">Department</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select><Field label="Bought on"><input type="date" name="purchaseDate" className="inp" /></Field><input name="cost" placeholder="Cost ₹" className="inp" /><Field label="Warranty until"><input type="date" name="warrantyUntil" className="inp" /></Field><input name="supplier" placeholder="Supplier" className="inp" /><button className="btn">Save</button></form>
        <form action={addScheduleAction} className="card grid gap-2"><h2 className="font-semibold">Regular service</h2><select name="equipmentId" className="inp">{eqs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select><input name="title" placeholder="e.g. Clean AC filters" required className="inp" /><input name="everyDays" placeholder="Repeat every … days" required className="inp" /><Field label="First due"><input type="date" name="firstDue" required className="inp" /></Field><input name="leadDays" placeholder="Make the job … days early" className="inp" /><button className="btn">Save</button></form>
        <form action={saveAmcAction} className="card grid gap-2"><h2 className="font-semibold">Service contract (AMC)</h2><select name="equipmentId" className="inp">{eqs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select><input name="vendorName" placeholder="Company" required className="inp" /><Field label="Starts"><input type="date" name="startDate" required className="inp" /></Field><Field label="Ends"><input type="date" name="endDate" required className="inp" /></Field><input name="cost" placeholder="Cost ₹" className="inp" /><button className="btn">Save</button></form>
        <form action={runMaintJobsAction} className="card"><button className="btn-sec">Run daily maintenance checks now</button><p className="mt-1 text-xs text-slate-500">Also runs by itself every hour.</p></form></div>}
    </Shell>
  );
}
