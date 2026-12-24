import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { todayStr, d, iso, addDays } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, Section, when } from "@/lib/ui";
import { tasks } from "@/modules";
import { addTaskAction, handoverAction, ackHandoverAction } from "../actions4";

export const dynamic = "force-dynamic";
const TONE: Record<string, any> = { OPEN: "amber", DONE: "blue", VERIFIED: "green" };

export default async function Tasks({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("tasks:do"); const q = await searchParams;
  const emp = await prisma.employee.findFirst({ where: { userId: u.id } });
  const sup = can(u, "tasks:verify");
  const from = iso(addDays(d(todayStr()), -7));
  const [mine, toCheck, depts, people, handovers, scores, report] = await Promise.all([
    prisma.task.findMany({ where: { OR: [{ assigneeId: u.id }, ...(emp?.departmentId ? [{ assigneeId: null, departmentId: emp.departmentId }] : [])], status: { not: "VERIFIED" } }, orderBy: { dueAt: "asc" } }),
    sup ? prisma.task.findMany({ where: { status: "DONE" }, orderBy: { dueAt: "asc" } }) : [],
    prisma.department.findMany({ orderBy: { name: "asc" } }),
    prisma.user.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    tasks.openHandovers(sup ? undefined : emp?.departmentId ?? "none"),
    can(u, "tasks:manage") ? tasks.departmentScores(from, todayStr()) : [],
    tasks.employeeReport(u.id, from, todayStr()),
  ]);
  const dn = new Map(depts.map((x) => [x.id, x.name]));
  const row = (t: any) => <Link key={t.id} href={`/tasks/${t.id}`} className={`card mb-2 flex flex-wrap items-center justify-between gap-2 ${t.status === "OPEN" && t.dueAt < new Date() ? "border-red-300 bg-red-50" : ""}`}><span><b>{t.title}</b> <span className="text-xs text-slate-500">{t.number} · {dn.get(t.departmentId)}</span>{t.returnedNote && <span className="block text-sm text-red-700">Sent back: {t.returnedNote}</span>}</span><span className="text-sm">due {when(t.dueAt)} <Badge tone={TONE[t.status]}>{t.status}</Badge>{t.escalatedAt && <Badge tone="red">late: sent up</Badge>}</span></Link>;
  return (
    <Shell user={u} title="Tasks" err={q.err} ok={q.ok}>
      <div className="mb-4 flex flex-wrap gap-2">{can(u, "tasks:manage") && <Link href="/tasks/manage" className="btn-sec">Set up daily tasks</Link>}<Link href="/cases" className="btn-sec">Complaints and incidents</Link></div>
      {handovers.length > 0 && <div className="mb-4">{handovers.map((h) => <div key={h.id} className="card mb-2 border-amber-300 bg-amber-50"><b>Shift handover from {h.fromName}</b> <span className="text-xs text-slate-500">{when(h.createdAt)} · {dn.get(h.departmentId)}</span><p className="my-1">{h.notes}</p>{h.fromUserId !== u.id ? <form action={ackHandoverAction}><input type="hidden" name="id" value={h.id} /><button className="btn">I have read this</button></form> : <span className="text-sm text-slate-500">Waiting for the next shift.</span>}</div>)}</div>}
      <Section title={`My tasks (${mine.length})`}>{mine.length === 0 ? <Empty>No tasks for you.</Empty> : mine.map(row)}</Section>
      {sup && <Section title={`Waiting for you to check (${toCheck.length})`}>{toCheck.length === 0 ? <Empty>Nothing to check.</Empty> : toCheck.map(row)}</Section>}
      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <form action={handoverAction} className="card grid gap-2"><h2 className="font-semibold">Shift handover</h2><select name="departmentId" defaultValue={emp?.departmentId ?? ""} className="inp">{depts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><textarea name="notes" rows={3} required placeholder="What must the next shift know?" className="inp" /><button className="btn">Record handover</button></form>
        {sup && <form action={addTaskAction} className="card grid gap-2"><h2 className="font-semibold">Give a one-off task</h2><input name="title" required placeholder="Task" className="inp" /><select name="departmentId" className="inp">{depts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><select name="assigneeId" className="inp"><option value="">Anyone in the department</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><Field label="Due"><input type="datetime-local" name="dueAt" required className="inp" /></Field><textarea name="items" rows={2} placeholder="Steps, one per line (optional)" className="inp" /><label className="flex items-center gap-2"><input type="checkbox" name="photo" value="yes" /> Photo required</label><button className="btn">Give task</button></form>}
      </div>
      <Section title="My last 7 days"><div className="card">{report.assigned} tasks · {report.onTime} on time · {report.late} late · {report.notDone} not done · {report.verified} checked OK</div></Section>
      {scores.length > 0 && <Section title="Department scores, last 7 days"><div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Department</th><th className="th text-right">Due</th><th className="th text-right">On time</th><th className="th text-right">Late</th><th className="th text-right">Not done</th><th className="th text-right">Score</th></tr></thead><tbody>{scores.map((s) => <tr key={s.department.id}><td className="td">{s.department.name}</td><td className="td text-right">{s.due}</td><td className="td text-right">{s.onTime}</td><td className="td text-right">{s.late}</td><td className="td text-right">{s.missed}</td><td className="td text-right font-semibold">{s.scorePct}%</td></tr>)}</tbody></table></div></Section>}
    </Shell>
  );
}
