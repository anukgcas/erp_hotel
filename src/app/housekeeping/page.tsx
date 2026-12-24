import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { d, todayStr } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Section } from "@/lib/ui";
import * as hk from "@/modules/housekeeping";
import { generateTasksAction, assignTaskAction, inspectTaskAction, linenAction } from "../actions2";

export const dynamic = "force-dynamic";
const TONE = { PENDING: "red", ASSIGNED: "amber", IN_PROGRESS: "blue", DONE: "amber", APPROVED: "green" } as const;

export default async function Housekeeping({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("hk:view"); const q = await searchParams;
  const assign = can(u, "hk:assign"), inspect = can(u, "hk:inspect");
  const date = d(todayStr());
  const [rawTasks, rooms, staff, linen] = await Promise.all([
    prisma.hkTask.findMany({ where: { date }, orderBy: [{ status: "asc" }, { createdAt: "asc" }] }),
    prisma.room.findMany({ select: { id: true, number: true } }),
    prisma.user.findMany({ where: { active: true, roles: { some: { role: { key: { in: ["housekeeping_staff", "housekeeping_supervisor"] } } } } }, select: { id: true, name: true } }),
    prisma.linenItem.findMany({ orderBy: { name: "asc" } }),
  ]);
  const rn = new Map(rooms.map((r) => [r.id, r]));
  const tasks = rawTasks.map((t) => ({ ...t, room: t.roomId ? rn.get(t.roomId) ?? null : null }));
  const names = new Map(staff.map((s) => [s.id, s.name]));
  const outstanding = await Promise.all(linen.map(async (l) => ({ l, n: await hk.linenOutstanding(prisma, l.id) })));
  const mine = tasks.filter((t) => t.assigneeId === u.id && ["ASSIGNED", "IN_PROGRESS"].includes(t.status));
  return (
    <Shell user={u} title="Housekeeping · today" err={q.err} ok={q.ok}>
      <div className="mb-4 flex flex-wrap gap-2">
        {assign && <form action={generateTasksAction}><button className="btn">Make today&apos;s cleaning list</button></form>}
        {can(u, "hk:count") && <Link href="/housekeeping/count" className="btn-sec">Count occupied rooms</Link>}
        {can(u, "maint:report") && <Link href="/maintenance" className="btn-sec">Report a fault</Link>}
      </div>
      {mine.length > 0 && <Section title="My tasks">{mine.map((t) => <Link key={t.id} href={`/housekeeping/task/${t.id}`} className="card mb-2 block text-lg font-medium">{hk.taskLabel(t)} · {t.status === "ASSIGNED" ? "Start" : "Continue"} →</Link>)}</Section>}
      <Section title={`All tasks (${tasks.length})`}>
        <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Where</th><th className="th">Type</th><th className="th">Status</th><th className="th">Who</th><th className="th" /></tr></thead><tbody>
          {tasks.length === 0 && <tr><td className="td text-slate-500" colSpan={5}>No tasks yet. Press &quot;Make today&apos;s cleaning list&quot;.</td></tr>}
          {tasks.map((t) => <tr key={t.id}><td className="td font-medium">{hk.taskLabel(t)}</td><td className="td">{t.type.replace("_", " ").toLowerCase()}</td><td className="td"><Badge tone={TONE[t.status]}>{t.status.replace("_", " ")}</Badge></td><td className="td">{names.get(t.assigneeId ?? "") ?? "—"}</td><td className="td">
            {assign && ["PENDING", "ASSIGNED"].includes(t.status) && <form action={assignTaskAction} className="flex gap-1"><input type="hidden" name="id" value={t.id} /><select name="assigneeId" className="inp !min-h-9" defaultValue={t.assigneeId ?? ""}>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select><button className="btn-sec !min-h-9 !px-3">Assign</button></form>}
            {inspect && t.status === "DONE" && <form action={inspectTaskAction} className="flex gap-1"><input type="hidden" name="id" value={t.id} /><input name="note" placeholder="Note" className="inp !min-h-9 !w-28" /><button name="decision" value="pass" className="btn !min-h-9 !px-3">Pass</button><button name="decision" value="fail" className="btn-danger !min-h-9 !px-3">Redo</button></form>}
          </td></tr>)}
        </tbody></table></div>
      </Section>
      {can(u, "hk:linen") && (
        <Section title="Linen">
          <p className="mb-2 text-sm text-slate-600">Still out / unaccounted: {outstanding.map((o) => `${o.l.name} ${o.n}`).join(" · ")}</p>
          <form action={linenAction} className="card grid gap-3 sm:grid-cols-5"><Field label="Item"><select name="itemId" className="inp">{linen.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field><Field label="What happened"><select name="kind" className="inp"><option value="SENT">Sent to laundry</option><option value="RETURNED">Returned</option><option value="DAMAGED">Damaged</option><option value="MISSING">Missing</option></select></Field><Field label="How many"><input name="qty" inputMode="numeric" required className="inp" /></Field><Field label="Note"><input name="note" className="inp" /></Field><div className="flex items-end"><button className="btn w-full">Record</button></div></form>
        </Section>)}
    </Shell>
  );
}
