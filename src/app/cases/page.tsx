import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, when } from "@/lib/ui";
import { openCaseAction, caseNoteAction, assignCaseAction, resolveCaseAction } from "../actions4";

export const dynamic = "force-dynamic";
const KINDS: Record<string, string> = { COMPLAINT: "Complaint", REQUEST: "Request", DAMAGE: "Damage", GUEST_DISPUTE: "Guest dispute", OTHER: "Other" };

export default async function Cases({ searchParams }: { searchParams: Promise<{ id?: string; all?: string; err?: string; ok?: string }> }) {
  const u = await pageUser("cases:log"); const q = await searchParams; const manage = can(u, "cases:manage");
  const [list, depts, people] = await Promise.all([prisma.case.findMany({ where: q.all ? {} : { status: { not: "RESOLVED" } }, orderBy: { createdAt: "desc" }, take: 60 }), prisma.department.findMany({ orderBy: { name: "asc" } }), prisma.user.findMany({ where: { active: true }, orderBy: { name: "asc" } })]);
  const sel = q.id ? await prisma.case.findUnique({ where: { id: q.id }, include: { notes: { orderBy: { createdAt: "asc" } } } }) : null;
  const names = new Map(people.map((p) => [p.id, p.name]));
  return (
    <Shell user={u} title="Complaints, requests and incidents" err={q.err} ok={q.ok}>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <form action={openCaseAction} className="card mb-4 grid gap-2"><h2 className="font-semibold">Log something</h2><select name="kind" className="inp">{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select><input name="title" required placeholder="Short title" className="inp" /><textarea name="description" rows={3} required placeholder="What happened?" className="inp" /><select name="departmentId" className="inp"><option value="">Department (optional)</option>{depts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select><button className="btn">Log it</button></form>
          <div className="mb-2 text-sm"><Link className="underline" href={q.all ? "/cases" : "/cases?all=1"}>{q.all ? "Show open only" : "Show closed too"}</Link></div>
          {list.length === 0 ? <Empty>Nothing open.</Empty> : list.map((c) => <Link key={c.id} href={`/cases?id=${c.id}${q.all ? "&all=1" : ""}`} className={`card mb-2 block ${sel?.id === c.id ? "border-slate-900" : ""}`}><b>{c.title}</b> <Badge tone={c.status === "RESOLVED" ? "green" : c.status === "OPEN" ? "red" : "amber"}>{c.status.replace("_", " ")}</Badge><div className="text-sm text-slate-500">{c.number} · {KINDS[c.kind]} · {when(c.createdAt)}{c.assigneeId && ` · ${names.get(c.assigneeId)}`}</div></Link>)}
        </div>
        {sel && <div className="card h-fit"><h2 className="font-semibold">{sel.title} <span className="text-sm font-normal text-slate-500">{sel.number}</span></h2><p className="my-2">{sel.description}</p><p className="text-sm text-slate-500">Logged by {sel.openedByName}{sel.guestId && <> · <Link className="underline" href={`/crm/guest/${sel.guestId}`}>guest</Link></>}</p>
          <div className="my-3 space-y-1">{sel.notes.map((n) => <div key={n.id} className="rounded bg-slate-50 p-2 text-sm"><b>{n.userName}</b> <span className="text-xs text-slate-500">{when(n.createdAt)}</span><br />{n.text}</div>)}</div>
          {sel.status !== "RESOLVED" && <>
            <form action={caseNoteAction} className="mb-2 flex gap-2"><input type="hidden" name="id" value={sel.id} /><input name="text" required placeholder="Add a follow-up note" className="inp" /><button className="btn-sec">Add</button></form>
            {manage && <><form action={assignCaseAction} className="mb-2 flex gap-2"><input type="hidden" name="id" value={sel.id} /><select name="assigneeId" className="inp">{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button className="btn-sec">Give to</button></form>
              <form action={resolveCaseAction} className="flex gap-2"><input type="hidden" name="id" value={sel.id} /><input name="text" required placeholder="What was done" className="inp" /><button className="btn">Close</button></form></>}</>}</div>}
      </div>
    </Shell>
  );
}
