import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pendingFor } from "@/core/approvals";
import { fmt } from "@/core/money";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { decideAction, requestApprovalAction, cancelRequestAction } from "../actions";

export default async function Approvals({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("approvals:view"); const { err, ok } = await searchParams;
  const inbox = await pendingFor(u);
  const mine = await prisma.approvalRequest.findMany({ where: { requestedById: u.id }, include: { steps: { orderBy: { level: "asc" } } }, orderBy: { createdAt: "desc" }, take: 20 });
  const policies = await prisma.approvalPolicy.findMany({ where: { active: true }, orderBy: { name: "asc" } });
  const names = Object.fromEntries((await prisma.approvalPolicy.findMany()).map((p) => [p.actionType, p.name]));
  return (
    <Shell user={u} title="Approvals" err={err} ok={ok}>
      <h2 className="mb-2 font-semibold">Waiting for you ({inbox.length})</h2>
      <div className="mb-8 space-y-3">
        {inbox.length === 0 && <div className="card text-slate-500">Nothing to approve.</div>}
        {inbox.map((r) => (
          <div key={r.id} className="card">
            <div className="font-medium">{names[r.actionType] ?? r.actionType} {r.amount && <span>· ₹{fmt(r.amount.toString())}</span>}</div>
            <div className="text-sm text-slate-600">{r.reason}</div>
            <div className="mb-3 text-xs text-slate-400">Level {(r.steps.find((s) => s.status === "PENDING")?.level)} of {r.steps.length} · {r.createdAt.toLocaleString("en-IN")}</div>
            <form action={decideAction} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="id" value={r.id} />
              <input name="comment" placeholder="Comment (required to reject)" className="inp flex-1" />
              <button name="decision" value="approve" className="btn">Approve</button>
              <button name="decision" value="reject" className="btn-danger">Reject</button>
            </form>
          </div>
        ))}
      </div>
      {can(u, "approvals:request") && (
        <>
          <h2 className="mb-2 font-semibold">Ask for approval</h2>
          <form action={requestApprovalAction} className="card mb-8 grid gap-3 sm:grid-cols-4">
            <Field label="What for"><select name="actionType" className="inp">{policies.map((p) => <option key={p.id} value={p.actionType}>{p.name}</option>)}</select></Field>
            <Field label="Amount (₹, if any)"><input name="amount" inputMode="decimal" className="inp" /></Field>
            <Field label="Reason"><input name="reason" required className="inp" /></Field>
            <div className="flex items-end"><button className="btn w-full">Send</button></div>
            <p className="text-xs text-slate-400 sm:col-span-4">Stage 1 lets you test the approval flow directly. From Stage 2 the modules raise these requests themselves (discounts, refunds, write-offs…).</p>
          </form>
        </>
      )}
      <h2 className="mb-2 font-semibold">Your requests</h2>
      <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Date</th><th className="th">What</th><th className="th">Amount</th><th className="th">Status</th><th className="th"></th></tr></thead><tbody>
        {mine.map((r) => (
          <tr key={r.id}><td className="td">{r.createdAt.toLocaleDateString("en-IN")}</td><td className="td">{names[r.actionType] ?? r.actionType}</td><td className="td">{r.amount ? fmt(r.amount.toString()) : ""}</td>
            <td className="td">{r.status}{r.status === "PENDING" && ` (level ${r.steps.find((s) => s.status === "PENDING")?.level}/${r.steps.length})`}</td>
            <td className="td">{r.status === "PENDING" && <form action={cancelRequestAction}><input type="hidden" name="id" value={r.id} /><button className="text-sm underline">Cancel</button></form>}</td></tr>
        ))}
        {mine.length === 0 && <tr><td className="td text-slate-400" colSpan={5}>No requests yet.</td></tr>}
      </tbody></table></div>
    </Shell>
  );
}
