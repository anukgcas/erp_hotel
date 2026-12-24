import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell } from "@/lib/shell";
import { savePolicyAction } from "../../actions";

export default async function Policies({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("admin:approvals:policy"); const { err, ok } = await searchParams;
  const [policies, roles] = await Promise.all([prisma.approvalPolicy.findMany({ include: { levels: { orderBy: { level: "asc" } } }, orderBy: { name: "asc" } }), prisma.role.findMany({ orderBy: { name: "asc" } })]);
  return (
    <Shell user={u} title="Approval levels and limits" err={err} ok={ok}>
      <p className="mb-4 text-sm text-slate-500">Each level names the role that must approve. A level with a &quot;from ₹&quot; amount applies only to requests of that amount or more. The person who asks can never approve. <b>These limits are placeholders (owner approves everything) until you set the real ones.</b></p>
      <div className="space-y-3">
        {policies.map((p) => (
          <details key={p.id} className="card">
            <summary className="cursor-pointer font-medium">{p.name} <span className="text-sm text-slate-400">· {p.active ? p.levels.map((l) => `${l.approverRoleKey}${l.minAmount ? " ≥₹" + l.minAmount : ""}`).join(" → ") : "OFF (requests are refused)"}</span></summary>
            <form action={savePolicyAction} className="mt-3 space-y-2"><input type="hidden" name="actionType" value={p.actionType} />
              {[0, 1, 2, 3].map((i) => { const l = p.levels[i]; return (
                <div key={i} className="flex flex-wrap items-center gap-2"><span className="w-16 text-sm">Level {i + 1}</span>
                  <select name={`role${i}`} defaultValue={l?.approverRoleKey ?? ""} className="inp max-w-xs"><option value="">— none —</option>{roles.map((r) => <option key={r.id} value={r.key}>{r.name}</option>)}</select>
                  <input name={`min${i}`} defaultValue={l?.minAmount?.toString() ?? ""} placeholder="from ₹ (blank = always)" inputMode="decimal" className="inp max-w-56" /></div>
              ); })}
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={p.active} className="h-5 w-5" />Active (if off, this action is refused)</label>
              <button className="btn">Save</button></form>
          </details>
        ))}
      </div>
    </Shell>
  );
}
