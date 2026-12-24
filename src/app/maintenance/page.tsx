import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, inr, when } from "@/lib/ui";
import { reportFaultAction, assignTicketAction, startWorkAction, recordWorkAction, confirmFixAction } from "../actions2";

export const dynamic = "force-dynamic";
const PT = { LOW: "slate", MEDIUM: "blue", HIGH: "amber", URGENT: "red" } as const;

export default async function Maintenance({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("maint:report"); const q = await searchParams;
  const [tickets, rooms, techs] = await Promise.all([
    prisma.ticket.findMany({ where: { status: { not: "CLOSED" } }, include: { room: true }, orderBy: [{ priority: "desc" }, { createdAt: "asc" }] }),
    prisma.room.findMany({ where: { active: true }, orderBy: { number: "asc" } }),
    prisma.user.findMany({ where: { active: true, roles: { some: { role: { key: "maintenance_technician" } } } }, select: { id: true, name: true } }),
  ]);
  const manage = can(u, "maint:manage"), work = can(u, "maint:work");
  return (
    <Shell user={u} title="Maintenance tickets" err={q.err} ok={q.ok}>
      <form action={reportFaultAction} className="card mb-6 grid gap-3 sm:grid-cols-4">
        <h2 className="font-semibold sm:col-span-4">Report a fault</h2>
        <div className="sm:col-span-2"><Field label="What is wrong"><input name="title" required className="inp" /></Field></div>
        <Field label="Room"><select name="roomId" className="inp"><option value="">Not a room</option>{rooms.map((r) => <option key={r.id} value={r.id}>{r.number}</option>)}</select></Field>
        <Field label="Or place"><input name="location" className="inp" placeholder="Lobby, kitchen…" /></Field>
        <Field label="How urgent"><select name="priority" defaultValue="MEDIUM" className="inp"><option value="LOW">Low</option><option value="MEDIUM">Medium</option><option value="HIGH">High</option><option value="URGENT">Urgent</option></select></Field>
        <Field label="Room unusable?"><select name="offSale" className="inp"><option value="no">No</option><option value="yes">Yes, take it off sale</option></select></Field>
        <div className="sm:col-span-2"><Field label="More detail"><input name="description" className="inp" /></Field></div>
        <div className="flex items-end sm:col-span-4"><button className="btn w-full sm:w-auto">Create ticket</button></div>
      </form>
      {tickets.map((t) => (
        <div key={t.id} className="card mb-3">
          <div className="flex flex-wrap items-center gap-2"><b>{t.number}</b><Badge tone={PT[t.priority]}>{t.priority}</Badge><Badge>{t.status.replace("_", " ")}</Badge>{t.offSale && <Badge tone="red">Room off sale</Badge>}<span>{t.title}</span><span className="text-sm text-slate-500">{t.room ? `Room ${t.room.number}` : t.location} · {when(t.createdAt)}</span></div>
          {t.workDone && <p className="mt-1 text-sm">Work: {t.workDone}{t.partsUsed ? ` · parts: ${t.partsUsed}` : ""}{t.cost ? ` · ${inr(t.cost)}` : ""}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {manage && ["OPEN", "ASSIGNED"].includes(t.status) && <form action={assignTicketAction} className="flex gap-1"><input type="hidden" name="id" value={t.id} /><select name="techId" className="inp !min-h-10">{techs.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><button className="btn-sec !min-h-10">Assign</button></form>}
            {work && t.status === "ASSIGNED" && t.assignedToId === u.id && <form action={startWorkAction}><input type="hidden" name="id" value={t.id} /><button className="btn !min-h-10">Start work</button></form>}
            {work && t.status === "IN_PROGRESS" && t.assignedToId === u.id && <form action={recordWorkAction} className="flex flex-wrap gap-1"><input type="hidden" name="id" value={t.id} /><input name="workDone" required placeholder="What was done" className="inp !min-h-10 !w-48" /><input name="partsUsed" placeholder="Parts" className="inp !min-h-10 !w-32" /><input name="cost" inputMode="decimal" placeholder="Cost ₹" className="inp !min-h-10 !w-24" /><button className="btn !min-h-10">Done</button></form>}
            {t.status === "FIXED" && t.reportedById !== u.id && <form action={confirmFixAction} className="flex gap-1"><input type="hidden" name="id" value={t.id} /><input name="note" placeholder="Note" className="inp !min-h-10 !w-32" /><button name="decision" value="ok" className="btn !min-h-10">Confirm fixed</button><button name="decision" value="no" className="btn-danger !min-h-10">Not fixed</button></form>}
          </div>
        </div>))}
      {tickets.length === 0 && <div className="card text-slate-500">No open tickets.</div>}
    </Shell>
  );
}
