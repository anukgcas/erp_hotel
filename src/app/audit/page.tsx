import { prisma } from "@/core/db";
import { verifyChain } from "@/core/audit";
import { pageUser } from "@/lib/session";
import { Shell } from "@/lib/shell";

export default async function Audit({ searchParams }: { searchParams: Promise<{ q?: string; entity?: string }> }) {
  const u = await pageUser("audit:view"); const { q, entity } = await searchParams;
  const broken = await verifyChain(prisma);
  const rows = await prisma.activityLog.findMany({
    where: { ...(entity ? { entity } : {}), ...(q ? { OR: [{ action: { contains: q } }, { actorName: { contains: q, mode: "insensitive" } }, { entityId: { contains: q } }] } : {}) },
    orderBy: { id: "desc" }, take: 200,
  });
  return (
    <Shell user={u} title="Activity log">
      <div className={`card mb-4 ${broken === null ? "border-green-300" : "border-red-400 bg-red-50"}`}>
        {broken === null ? "Integrity check passed: every entry is intact and in sequence." : `WARNING: the log has been tampered with at entry #${broken}. Tell the owner and your software provider now.`}
      </div>
      <form className="mb-4 flex gap-2"><input name="q" defaultValue={q} placeholder="Search action, person or record id" className="inp max-w-sm" /><button className="btn-sec">Search</button></form>
      <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">#</th><th className="th">When</th><th className="th">Who</th><th className="th">What</th><th className="th">Record</th><th className="th">Before → after</th><th className="th">Reason</th></tr></thead><tbody>
        {rows.map((r) => <tr key={String(r.id)}><td className="td">{String(r.id)}</td><td className="td whitespace-nowrap">{r.at.toLocaleString("en-IN")}</td><td className="td">{r.actorName ?? "system"}</td><td className="td">{r.action}</td><td className="td">{r.entity} {r.entityId?.slice(0, 10)}</td>
          <td className="td max-w-md break-words font-mono text-xs">{r.oldValue !== null && <div className="text-slate-500">{JSON.stringify(r.oldValue)}</div>}{r.newValue !== null && <div>→ {JSON.stringify(r.newValue)}</div>}</td><td className="td">{r.reason}</td></tr>)}
      </tbody></table></div>
      <p className="mt-2 text-xs text-slate-400">Showing the latest 200 entries. Entries cannot be edited or deleted.</p>
    </Shell>
  );
}
