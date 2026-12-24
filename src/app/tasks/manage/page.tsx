import Link from "next/link";
import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge } from "@/lib/ui";
import { saveTemplateAction, generateTasksAction } from "../../actions4";

export const dynamic = "force-dynamic";
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export default async function Manage({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("tasks:manage"); const q = await searchParams;
  const [ts, depts] = await Promise.all([prisma.taskTemplate.findMany({ orderBy: [{ departmentId: "asc" }, { title: "asc" }] }), prisma.department.findMany({ orderBy: { name: "asc" } })]);
  const dn = new Map(depts.map((x) => [x.id, x.name]));
  return (
    <Shell user={u} title="Set up daily, weekly and monthly tasks" err={q.err} ok={q.ok}>
      <p className="mb-4 flex flex-wrap items-center gap-3"><Link href="/tasks" className="underline">← Tasks</Link><form action={generateTasksAction}><button className="btn-sec">Make today's tasks now</button></form><span className="text-sm text-slate-500">They are also made every morning and given to the person on the roster.</span></p>
      <form action={saveTemplateAction} className="card mb-6 grid gap-3 sm:grid-cols-4"><h2 className="font-semibold sm:col-span-4">New task</h2>
        <Field label="Department"><select name="departmentId" className="inp">{depts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field><div className="sm:col-span-2"><Field label="Task name"><input name="title" required className="inp" /></Field></div><Field label="Due by"><input type="time" name="dueTime" required className="inp" /></Field>
        <Field label="How often"><select name="frequency" className="inp"><option value="DAILY">Every day</option><option value="WEEKLY">Every week</option><option value="MONTHLY">Every month</option></select></Field><Field label="Weekly: on"><select name="weekday" className="inp"><option value="">—</option>{DAYS.map((x, i) => <option key={i} value={i}>{x}</option>)}</select></Field><Field label="Monthly: day (1–28)"><input name="monthDay" inputMode="numeric" className="inp" /></Field><label className="flex items-end gap-2 pb-3"><input type="checkbox" name="photo" value="yes" /> Photo required</label>
        <div className="sm:col-span-4"><Field label="Checklist, one step per line"><textarea name="items" rows={4} required className="inp" /></Field></div><div><button className="btn">Save task</button></div></form>
      <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Task</th><th className="th">Department</th><th className="th">When</th><th className="th">Steps</th><th className="th" /></tr></thead><tbody>{ts.map((t) => <tr key={t.id}><td className="td">{t.title} {!t.active && <Badge tone="slate">off</Badge>}{t.photoRequired && <Badge tone="blue">photo</Badge>}</td><td className="td">{dn.get(t.departmentId)}</td><td className="td">{t.frequency === "DAILY" ? "Every day" : t.frequency === "WEEKLY" ? `Every ${DAYS[t.weekday ?? 0]}` : `Day ${t.monthDay} of the month`} by {t.dueTime}</td><td className="td">{(t.items as any[]).length}</td><td className="td"><form action={saveTemplateAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="departmentId" value={t.departmentId} /><input type="hidden" name="title" value={t.title} /><input type="hidden" name="frequency" value={t.frequency} /><input type="hidden" name="weekday" value={t.weekday ?? ""} /><input type="hidden" name="monthDay" value={t.monthDay ?? ""} /><input type="hidden" name="dueTime" value={t.dueTime} /><input type="hidden" name="items" value={(t.items as any[]).map((i) => i.text).join("\n")} /><input type="hidden" name="photo" value={t.photoRequired ? "yes" : "no"} /><input type="hidden" name="active" value={t.active ? "no" : "yes"} /><button className="btn-sec !min-h-9">{t.active ? "Turn off" : "Turn on"}</button></form></td></tr>)}
        {ts.length === 0 && <tr><td className="td text-slate-500" colSpan={5}>No tasks set up yet.</td></tr>}</tbody></table></div>
    </Shell>
  );
}
