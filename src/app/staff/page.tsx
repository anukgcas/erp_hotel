import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { fmt } from "@/core/money";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { saveEmployeeAction } from "../actions";

export default async function Staff({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("staff:view"); const { err, ok } = await searchParams;
  const showSalary = can(u, "staff:salary:view");
  const [depts, emps] = await Promise.all([prisma.department.findMany({ orderBy: { name: "asc" } }), prisma.employee.findMany({ include: { department: true }, orderBy: { code: "asc" } })]);
  return (
    <Shell user={u} title={`Staff (${emps.length})`} err={err} ok={ok}>
      <nav className="mb-4 flex flex-wrap gap-2"><a className="btn-sec" href="/staff/attendance">Attendance</a><a className="btn-sec" href="/staff/leave">Leave and advances</a>{can(u, "staff:payroll") && <a className="btn-sec" href="/staff/payroll">Payroll</a>}<a className="btn-sec" href="/staff/more">Meals, rooms, leaving</a></nav>
      <div className="card mb-6 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Code</th><th className="th">Name</th><th className="th">Department</th><th className="th">Role</th><th className="th">Phone</th><th className="th">Joined</th>{showSalary && <th className="th">Salary ₹</th>}<th className="th">Status</th></tr></thead><tbody>
        {emps.map((e) => <tr key={e.id}><td className="td">{e.code}</td><td className="td">{e.name}</td><td className="td">{e.department?.name}</td><td className="td">{e.designation}</td><td className="td">{e.phone}</td><td className="td">{e.joinDate?.toISOString().slice(0, 10)}</td>{showSalary && <td className="td">{e.monthlySalary ? fmt(e.monthlySalary.toString()) : ""}</td>}<td className="td">{e.status === "ACTIVE" ? "Active" : "Left"}</td></tr>)}
        {emps.length === 0 && <tr><td className="td text-slate-400" colSpan={8}>No staff yet.</td></tr>}
      </tbody></table></div>
      {can(u, "staff:manage") && (
        <form action={saveEmployeeAction} className="card grid gap-3 sm:grid-cols-4">
          <Field label="Staff code"><input name="code" required className="inp" /></Field><Field label="Name"><input name="name" required className="inp" /></Field>
          <Field label="Phone"><input name="phone" inputMode="tel" className="inp" /></Field><Field label="Designation"><input name="designation" className="inp" /></Field>
          <Field label="Department"><select name="departmentCode" className="inp"><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.code}>{d.name}</option>)}</select></Field>
          <Field label="Joining date"><input name="joinDate" type="date" className="inp" /></Field>
          {showSalary && <Field label="Monthly salary ₹"><input name="monthlySalary" inputMode="decimal" className="inp" /></Field>}
          <Field label="Status"><select name="active" className="inp"><option value="yes">Active</option><option value="no">Left</option></select></Field>
          <div className="sm:col-span-4"><button className="btn">Save staff record</button> <span className="ml-2 text-xs text-slate-400">Existing code = update. Records are never deleted; mark as Left.</span></div>
        </form>
      )}
    </Shell>
  );
}
