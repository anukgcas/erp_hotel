import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { todayStr } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, Section, day, inr } from "@/lib/ui";
import * as rn from "@/modules/rentals";
import { saveTenantAction, createAgreementAction, depositAction, generateDuesAction, rentPaymentAction, endAgreementAction, refundDepositAction, runRentalJobsAction } from "../actions3";

export const dynamic = "force-dynamic";

export default async function Rentals({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("rent:view"); const q = await searchParams; const manage = can(u, "rent:manage");
  const [tenants, agreements, unpaid] = await Promise.all([prisma.tenant.findMany({ where: { active: true }, orderBy: { name: "asc" } }), prisma.rentalAgreement.findMany({ include: { tenant: true }, orderBy: { endDate: "asc" } }), rn.unpaidRent()]);
  const owing = unpaid.filter((x) => x.left.gt(0));
  const M = (n: string) => <select name={n} className="inp"><option>BANK</option><option>UPI</option><option>CASH</option><option>CARD</option></select>;
  return (
    <Shell user={u} title="Rentals" err={q.err} ok={q.ok}>
      <Section title={`Rent not yet received (${owing.length})`}>
        {owing.length === 0 ? <Empty>All rent raised so far has been received.</Empty> : owing.map((x) => (
          <div key={x.due.id} className={`card mb-2 ${x.overdue ? "border-red-300 bg-red-50" : ""}`}><div className="flex flex-wrap justify-between gap-2"><span><b>{x.due.agreement.tenant.name}</b> · {x.due.agreement.unit} · {x.due.month} · due {day(x.due.dueDate)} {x.overdue && <Badge tone="red">Overdue</Badge>}</span><b>{inr(x.left)}</b></div>
            {manage && <form action={rentPaymentAction} className="mt-2 grid gap-2 sm:grid-cols-5"><input type="hidden" name="id" value={x.due.id} /><input name="amount" defaultValue={x.left.toString()} className="inp" />{M("method")}<input name="reference" placeholder="Reference" className="inp" /><input type="date" name="paidOn" defaultValue={todayStr()} className="inp" /><button className="btn">Received</button></form>}</div>))}
      </Section>
      <Section title="Agreements">
        <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">No.</th><th className="th">Tenant / unit</th><th className="th text-right">Rent</th><th className="th">Ends</th><th className="th text-right">Deposit</th><th className="th">Status</th><th className="th" /></tr></thead><tbody>
          {agreements.map((a) => <tr key={a.id}><td className="td">{a.number}</td><td className="td">{a.tenant.name}<br /><span className="text-xs text-slate-500">{a.unit}</span></td><td className="td text-right">{inr(a.monthlyRent)}</td><td className="td">{day(a.endDate)}</td><td className="td text-right">{inr(a.deposit)}<br /><span className="text-xs text-slate-500">{a.depositReceivedOn ? "received" : "not received"}</span></td><td className="td"><Badge tone={a.status === "ACTIVE" ? "green" : "slate"}>{a.status}</Badge></td>
            <td className="td">{manage && a.status === "ACTIVE" && <div className="flex flex-col gap-1">
              {!a.depositReceivedOn && Number(a.deposit) > 0 && <form action={depositAction} className="flex gap-1"><input type="hidden" name="id" value={a.id} />{M("method")}<button className="btn-sec !min-h-9">Deposit received</button></form>}
              <form action={endAgreementAction} className="flex gap-1"><input type="hidden" name="id" value={a.id} /><input name="reason" required placeholder="Reason to end" className="inp !min-h-9 !w-36" /><button className="btn-sec !min-h-9">End</button></form></div>}
              {manage && a.status !== "ACTIVE" && a.depositReceivedOn && <form action={refundDepositAction} className="flex flex-wrap gap-1"><input type="hidden" name="id" value={a.id} />{M("method")}<input name="deduction" placeholder="Deduct ₹" className="inp !min-h-9 !w-24" /><input name="reason" placeholder="Why" className="inp !min-h-9 !w-28" /><button className="btn-sec !min-h-9">Settle deposit</button></form>}</td></tr>)}
          {agreements.length === 0 && <tr><td className="td text-slate-500" colSpan={7}>No agreements yet.</td></tr>}</tbody></table></div>
      </Section>
      {manage && <div className="grid gap-4 lg:grid-cols-2">
        <form action={saveTenantAction} className="card grid gap-3 sm:grid-cols-2"><h2 className="font-semibold sm:col-span-2">Add a tenant</h2><Field label="Name"><input name="name" required className="inp" /></Field><Field label="Phone"><input name="phone" className="inp" /></Field><Field label="Email"><input name="email" className="inp" /></Field><Field label="GST / PAN"><input name="taxId" className="inp" /></Field><div className="sm:col-span-2"><button className="btn w-full">Save tenant</button></div></form>
        <form action={createAgreementAction} encType="multipart/form-data" className="card grid gap-3 sm:grid-cols-2"><h2 className="font-semibold sm:col-span-2">New agreement</h2><Field label="Tenant"><select name="tenantId" className="inp">{tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field><Field label="Unit / space"><input name="unit" required className="inp" /></Field><Field label="Starts"><input type="date" name="startDate" required className="inp" /></Field><Field label="Ends"><input type="date" name="endDate" required className="inp" /></Field><Field label="Monthly rent ₹"><input name="rent" required className="inp" /></Field><Field label="Deposit ₹"><input name="deposit" className="inp" /></Field><Field label="Rent due on day"><input name="dueDay" defaultValue="1" className="inp" /></Field><Field label="Signed copy"><input type="file" name="agreement" className="inp" /></Field><Field label="Rent increase from"><input type="date" name="escDate" className="inp" /></Field><Field label="New rent ₹"><input name="escRent" className="inp" /></Field><div className="sm:col-span-2"><button className="btn w-full">Save agreement</button></div></form>
        <form action={generateDuesAction} className="card flex flex-wrap items-end gap-2"><Field label="Raise rent for month"><input name="month" defaultValue={todayStr().slice(0, 7)} className="inp" /></Field><button className="btn-sec">Raise rent</button><span className="text-xs text-slate-500 w-full">This also happens automatically each day.</span></form>
        <form action={runRentalJobsAction} className="card"><button className="btn-sec">Run daily rental checks now</button></form>
      </div>}
    </Shell>
  );
}
