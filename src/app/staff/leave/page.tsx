import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Section, day, inr } from "@/lib/ui";
import * as st from "@/modules/staff";
import { leaveTypeAction, requestLeaveAction, requestAdvanceAction } from "../../actions3";

export const dynamic = "force-dynamic";

export default async function Leave({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("self:requests"); const q = await searchParams;
  const mine = await prisma.employee.findFirst({ where: { userId: u.id } });
  const all = can(u, "staff:leave");
  const [types, emps, reqs, advs] = await Promise.all([prisma.leaveType.findMany({ where: { active: true } }), prisma.employee.findMany({ where: { status: "ACTIVE" }, orderBy: { name: "asc" } }), prisma.leaveRequest.findMany({ where: all ? {} : { employeeId: mine?.id ?? "none" }, orderBy: { createdAt: "desc" }, take: 40 }), prisma.salaryAdvance.findMany({ where: all ? {} : { employeeId: mine?.id ?? "none" }, orderBy: { createdAt: "desc" }, take: 20 })]);
  const en = new Map(emps.map((e) => [e.id, e.name])); const tn = new Map(types.map((t) => [t.id, t.name]));
  const year = new Date().getFullYear();
  const bal = mine ? await Promise.all(types.map(async (t) => ({ t, b: await st.leaveBalance(mine.id, t.id, year) }))) : [];
  const pick = all ? <Field label="For"><select name="employeeId" className="inp">{emps.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field> : <input type="hidden" name="employeeId" value={mine?.id ?? ""} />;
  return (
    <Shell user={u} title="Leave and salary advance" err={q.err} ok={q.ok}>
      {bal.length > 0 && <div className="mb-4 flex flex-wrap gap-2">{bal.map(({ t, b }) => <div key={t.id} className="card"><b>{t.name}</b><div className="text-sm text-slate-500">{JSON.stringify((b as any).left ?? (b as any).remaining ?? b)} left this year</div></div>)}</div>}
      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <form action={requestLeaveAction} className="card grid gap-3 sm:grid-cols-2"><h2 className="font-semibold sm:col-span-2">Ask for leave</h2>{pick}<Field label="Type"><select name="typeId" className="inp">{types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field><Field label="From"><input type="date" name="from" required className="inp" /></Field><Field label="To"><input type="date" name="to" className="inp" /></Field><Field label="Half day"><select name="half" className="inp"><option value="no">No</option><option value="yes">Yes</option></select></Field><Field label="Reason"><input name="reason" required className="inp" /></Field><div className="sm:col-span-2"><button className="btn w-full">Send for approval</button></div></form>
        <form action={requestAdvanceAction} className="card grid gap-3 sm:grid-cols-2"><h2 className="font-semibold sm:col-span-2">Ask for a salary advance</h2>{pick}<Field label="Amount ₹"><input name="amount" required inputMode="decimal" className="inp" /></Field><Field label="Take back over (months)"><input name="instalments" defaultValue="3" className="inp" /></Field><Field label="Paid by"><select name="method" className="inp"><option>CASH</option><option>BANK</option></select></Field><div className="sm:col-span-2"><Field label="Reason"><input name="reason" required className="inp" /></Field></div><div className="sm:col-span-2"><button className="btn w-full">Send for approval</button></div></form>
      </div>
      <Section title="Leave requests">{reqs.map((r) => <div key={r.id} className="card mb-1 flex flex-wrap justify-between gap-2"><span>{en.get(r.employeeId)} · {tn.get(r.typeId)} · {day(r.fromDate)} to {day(r.toDate)} ({r.days.toString()} day) · {r.reason}{r.conflictNote && <span className="block text-sm text-amber-700">{r.conflictNote}</span>}</span><Badge tone={r.status === "APPROVED" ? "green" : r.status === "PENDING" ? "amber" : "red"}>{r.status}</Badge></div>)}</Section>
      <Section title="Salary advances">{advs.map((a) => <div key={a.id} className="card mb-1 flex flex-wrap justify-between gap-2"><span>{en.get(a.employeeId)} · {inr(a.amount)} over {a.instalments} months · recovered {inr(a.recovered)}</span><Badge tone={a.status === "APPROVED" ? "green" : a.status === "PENDING" ? "amber" : "slate"}>{a.status}</Badge></div>)}</Section>
      {all && <Section title="Leave types"><form action={leaveTypeAction} className="card grid gap-3 sm:grid-cols-5"><Field label="Code"><input name="code" required className="inp" /></Field><Field label="Name"><input name="name" required className="inp" /></Field><Field label="Paid?"><select name="paid" className="inp"><option value="yes">Paid</option><option value="no">Unpaid</option></select></Field><Field label="Days a year"><input name="quota" className="inp" /></Field><div className="flex items-end"><button className="btn w-full">Save</button></div></form></Section>}
    </Shell>
  );
}
