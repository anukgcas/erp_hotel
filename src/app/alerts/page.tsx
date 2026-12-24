import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, when } from "@/lib/ui";
import { explainAlertAction, acceptAlertAction, runChecksAction } from "../actions2";

export const dynamic = "force-dynamic";

export default async function Alerts({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("alerts:view"); const q = await searchParams;
  const list = await prisma.alert.findMany({ orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 100 });
  const names = new Map((await prisma.user.findMany({ select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  return (
    <Shell user={u} title="Alerts" err={q.err} ok={q.ok}>
      <form action={runChecksAction} className="mb-4"><button className="btn-sec">Run today&apos;s checks now</button></form>
      {list.length === 0 && <div className="card text-slate-500">No alerts.</div>}
      {list.map((a) => (
        <div key={a.id} className={`card mb-3 ${a.status === "ACCEPTED" ? "opacity-60" : a.severity === "HIGH" ? "border-red-300" : ""}`}>
          <div className="flex flex-wrap items-center gap-2"><Badge tone={a.severity === "HIGH" ? "red" : a.severity === "MEDIUM" ? "amber" : "slate"}>{a.severity}</Badge><Badge tone={a.status === "OPEN" ? "red" : a.status === "EXPLAINED" ? "amber" : "green"}>{a.status}</Badge><b>{a.title}</b></div>
          {a.detail && <p className="mt-1 text-sm text-slate-600">{a.detail}</p>}
          <p className="text-xs text-slate-400">{when(a.createdAt)}</p>
          {a.explanation && <p className="mt-2 rounded bg-slate-50 p-2 text-sm">Explained by {names.get(a.explainedById ?? "")}: {a.explanation}</p>}
          {a.status !== "ACCEPTED" && can(u, "alerts:explain") && <form action={explainAlertAction} className="mt-2 flex gap-2"><input type="hidden" name="id" value={a.id} /><input name="text" required placeholder="What happened?" className="inp" /><button className="btn-sec">Explain</button></form>}
          {a.status === "EXPLAINED" && can(u, "alerts:accept") && a.explainedById !== u.id && <form action={acceptAlertAction} className="mt-2"><input type="hidden" name="id" value={a.id} /><button className="btn">Accept explanation</button></form>}
          {a.status === "EXPLAINED" && a.explainedById === u.id && <p className="mt-2 text-xs text-slate-500">Someone else must accept your explanation.</p>}
        </div>))}
    </Shell>
  );
}
