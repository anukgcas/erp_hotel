import { prisma } from "@/core/db";
import { todayStr } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Section, day } from "@/lib/ui";
import { mealAction, accommodationAction, startExitAction, tickExitAction, completeExitAction } from "../../actions3";

export const dynamic = "force-dynamic";

export default async function More({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("staff:manage"); const q = await searchParams;
  const [emps, acc, exits, meals] = await Promise.all([prisma.employee.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" } }), prisma.staffAccommodation.findMany({ where: { toDate: null } }), prisma.exitChecklist.findMany({ where: { completedAt: null } }), prisma.staffMeal.findMany({ where: { date: new Date(todayStr()) } })]);
  const all = new Map((await prisma.employee.findMany()).map((e) => [e.id, e.name]));
  const pick = <select name="employeeId" className="inp">{emps.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>;
  return (
    <Shell user={u} title="Staff meals, rooms and leaving" err={q.err} ok={q.ok}>
      <div className="grid gap-4 lg:grid-cols-2">
        <form action={mealAction} className="card grid gap-3 sm:grid-cols-3"><h2 className="font-semibold sm:col-span-3">Staff meal today ({meals.length} recorded)</h2><Field label="Who">{pick}</Field><Field label="Meal"><select name="meal" className="inp"><option>BREAKFAST</option><option>LUNCH</option><option>DINNER</option></select></Field><div className="flex items-end"><button className="btn w-full">Record</button></div></form>
        <form action={accommodationAction} className="card grid gap-3 sm:grid-cols-3"><h2 className="font-semibold sm:col-span-3">Staff accommodation</h2><Field label="Who">{pick}</Field><Field label="Where"><input name="place" className="inp" /></Field><div className="flex items-end gap-2"><button className="btn">Give</button><button name="vacate" value="1" className="btn-sec">Vacate</button></div></form>
      </div>
      <Section title="Currently housed">{acc.length === 0 ? <p className="text-slate-500">No one.</p> : acc.map((a) => <div key={a.id} className="card mb-1">{all.get(a.employeeId)} · {a.place} · since {day(a.fromDate)}</div>)}</Section>
      <Section title="Leaving checklist">
        <form action={startExitAction} className="card mb-3 flex flex-wrap items-end gap-2"><Field label="Who is leaving">{pick}</Field><button className="btn">Start checklist</button></form>
        {exits.map((x) => <div key={x.id} className="card mb-3"><b>{all.get(x.employeeId)}</b> <Badge tone="amber">in progress</Badge>
          {(x.items as any[]).map((it, i) => <form key={i} action={tickExitAction} className="flex items-center gap-2 py-1"><input type="hidden" name="employeeId" value={x.employeeId} /><input type="hidden" name="idx" value={i} /><input type="hidden" name="done" value={it.done ? "no" : "yes"} /><button className="btn-sec !min-h-9 w-10">{it.done ? "✓" : "○"}</button><span className={it.done ? "text-slate-400 line-through" : ""}>{it.text}</span></form>)}
          <form action={completeExitAction} className="mt-2 flex flex-wrap items-end gap-2"><input type="hidden" name="employeeId" value={x.employeeId} /><Field label="Last day"><input type="date" name="lastDay" defaultValue={todayStr()} className="inp" /></Field><Field label="Final payment ₹"><input name="finalPayment" defaultValue="0" className="inp" /></Field><button className="btn">Complete and mark as left</button></form></div>)}
      </Section>
    </Shell>
  );
}
