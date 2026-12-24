import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell } from "@/lib/shell";
import { Empty, inr } from "@/lib/ui";
import * as st from "@/modules/staff";

export const dynamic = "force-dynamic";

// A person sees only their own payslips, and only once the month's salary is approved.
export default async function Payslips() {
  const u = await pageUser("self:requests");
  const emp = await prisma.employee.findFirst({ where: { userId: u.id } });
  const slips = emp ? await prisma.payslip.findMany({ where: { employeeId: emp.id }, include: { run: true }, orderBy: { run: { month: "desc" } } }) : [];
  const ok = [];
  for (const s of slips) { try { ok.push(await st.payslipFor(u, s.id)); } catch { /* not ready */ } }
  return (
    <Shell user={u} title="My payslips">
      {ok.length === 0 ? <Empty>No payslip is ready yet.</Empty> : ok.map(({ slip }) => (
        <div key={slip.id} className="card mb-3"><h2 className="font-semibold">{slip.run.month}</h2>
          <table className="w-full"><tbody>
            <tr><td className="td">Monthly salary</td><td className="td text-right">{inr(slip.monthlySalary)}</td></tr>
            <tr><td className="td">Paid days</td><td className="td text-right">{slip.paidDays.toString()} of {slip.daysInMonth}</td></tr>
            <tr><td className="td">Earned</td><td className="td text-right">{inr(slip.earned)}</td></tr>
            <tr><td className="td">Advance taken back</td><td className="td text-right">{inr(slip.advanceDeduction)}</td></tr>
            <tr><td className="td">Other deduction {slip.otherNote && `(${slip.otherNote})`}</td><td className="td text-right">{inr(slip.otherDeduction)}</td></tr>
            <tr className="bg-slate-50 font-semibold"><td className="td">You get</td><td className="td text-right">{inr(slip.net)}</td></tr>
          </tbody></table></div>))}
    </Shell>
  );
}
