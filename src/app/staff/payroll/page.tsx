import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, inr } from "@/lib/ui";
import { preparePayrollAction, deductionAction, checkPayrollAction, submitPayrollAction, payPayrollAction } from "../../actions3";

export const dynamic = "force-dynamic";

export default async function Payroll({ searchParams }: { searchParams: Promise<{ run?: string; err?: string; ok?: string }> }) {
  const u = await pageUser("staff:payroll"); const q = await searchParams;
  const runs = await prisma.payrollRun.findMany({ orderBy: { month: "desc" }, take: 12 });
  const run = q.run ? await prisma.payrollRun.findUnique({ where: { id: q.run }, include: { slips: { orderBy: { employeeId: "asc" } } } }) : null;
  const en = new Map((await prisma.employee.findMany()).map((e) => [e.id, e.name]));
  const editable = run && ["DRAFT", "CHECKED"].includes(run.status);
  return (
    <Shell user={u} title="Payroll" err={q.err} ok={q.ok}>
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <form action={preparePayrollAction} className="card flex flex-wrap items-end gap-2"><Field label="Month (a month that has ended)"><input name="month" placeholder="2026-11" required className="inp" /></Field><button className="btn">Prepare salary from attendance</button></form>
        <div className="card">{runs.length === 0 ? "No salary runs yet." : runs.map((r) => <div key={r.id}><Link href={`/staff/payroll?run=${r.id}`} className="underline">{r.month}</Link> · {inr(r.total)} <Badge tone={r.status === "PAID" ? "green" : "amber"}>{r.status}</Badge></div>)}</div>
      </div>
      {run && <div className="card">
        <h2 className="mb-2 font-semibold">{run.month} <Badge tone={run.status === "PAID" ? "green" : "amber"}>{run.status}</Badge> total {inr(run.total)}</h2>
        <div className="overflow-x-auto"><table className="w-full"><thead><tr><th className="th">Name</th><th className="th text-right">Paid days</th><th className="th text-right">Salary earned</th><th className="th text-right">Advance</th><th className="th text-right">Other</th><th className="th text-right">Net</th></tr></thead><tbody>
          {run.slips.map((s) => <tr key={s.id}><td className="td">{en.get(s.employeeId)}</td><td className="td text-right">{s.paidDays.toString()} / {s.daysInMonth}</td><td className="td text-right">{inr(s.earned)}</td><td className="td text-right">{inr(s.advanceDeduction)}</td><td className="td text-right">{editable ? <form action={deductionAction} className="flex justify-end gap-1"><input type="hidden" name="run" value={run.id} /><input type="hidden" name="id" value={s.id} /><input name="amount" defaultValue={s.otherDeduction.toString()} className="inp !min-h-9 !w-20" /><input name="note" defaultValue={s.otherNote ?? ""} placeholder="note" className="inp !min-h-9 !w-28" /><button className="btn-sec !min-h-9">Save</button></form> : inr(s.otherDeduction)}</td><td className="td text-right font-semibold">{inr(s.net)}</td></tr>)}</tbody></table></div>
        <div className="mt-3 flex flex-wrap gap-2">
          {run.status === "DRAFT" && <form action={checkPayrollAction}><input type="hidden" name="run" value={run.id} /><button className="btn">Mark as checked (by a different person from who prepared it)</button></form>}
          {run.status === "CHECKED" && !run.approvalRequestId && <form action={submitPayrollAction}><input type="hidden" name="run" value={run.id} /><button className="btn">Send to management for approval</button></form>}
          {run.status === "CHECKED" && run.approvalRequestId && <span className="text-slate-500">Waiting for approval.</span>}
          {run.status === "APPROVED" && can(u, "acc:post") && <form action={payPayrollAction} className="flex gap-2"><input type="hidden" name="run" value={run.id} /><select name="method" className="inp"><option>BANK</option><option>CASH</option></select><button className="btn">Pay salaries</button></form>}
        </div>
        <p className="mt-2 text-xs text-slate-500">PF, ESI and tax deductions are not worked out by the system yet; add them as “Other” if needed. Staff see only their own payslip.</p></div>}
    </Shell>
  );
}
