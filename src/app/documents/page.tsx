import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { todayStr, d } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, Section, day, when } from "@/lib/ui";
import { documents } from "@/modules";
import { addDocumentAction, addVersionAction, documentAccessAction, archiveDocumentAction } from "../actions4";

export const dynamic = "force-dynamic";
const CAT: Record<string, string> = { EMPLOYEE: "Employee documents", VENDOR: "Vendor agreements", MAINTENANCE: "Maintenance agreements", RENTAL: "Rental agreements", INVOICE: "Purchase invoices and receipts", LICENCE: "Business licences", INSURANCE: "Insurance", WARRANTY: "Equipment warranties", POLICY: "Procedures and policies", OTHER: "Other" };

export default async function Documents({ searchParams }: { searchParams: Promise<{ id?: string; category?: string; q?: string; err?: string; ok?: string }> }) {
  const u = await pageUser("docs:view"); const q = await searchParams; const manage = can(u, "docs:manage");
  const [list, roles, people] = await Promise.all([documents.listDocuments(u, { category: q.category || undefined, q: q.q || undefined }), prisma.role.findMany({ orderBy: { name: "asc" } }), prisma.user.findMany({ where: { active: true }, orderBy: { name: "asc" } })]);
  const sel = q.id ? await documents.getDocument(u, q.id).catch(() => null) : null;
  const today = d(todayStr());
  const exp = (x: Date | null) => { if (!x) return null; const left = Math.round((x.getTime() - today.getTime()) / 86400000); return left < 0 ? <Badge tone="red">expired {day(x)}</Badge> : left <= 30 ? <Badge tone="amber">expires {day(x)}</Badge> : <span className="text-xs text-slate-500">expires {day(x)}</span>; };
  const Roles = ({ chosen }: { chosen: string[] }) => <div className="flex flex-wrap gap-2">{roles.map((r) => <label key={r.key} className="flex items-center gap-1 rounded border px-2 py-1 text-sm"><input type="checkbox" name="roles" value={r.key} defaultChecked={chosen.includes(r.key)} />{r.name}</label>)}</div>;
  return (
    <Shell user={u} title="Documents" err={q.err} ok={q.ok}>
      <form className="mb-4 flex flex-wrap items-end gap-2"><Field label="Search"><input name="q" defaultValue={q.q} className="inp" /></Field><Field label="Kind"><select name="category" defaultValue={q.category} className="inp"><option value="">All</option>{Object.entries(CAT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field><button className="btn-sec">Show</button></form>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>{list.length === 0 ? <Empty>No documents you can open.</Empty> : list.map((x) => <Link key={x.id} href={`/documents?id=${x.id}`} className={`card mb-2 block ${sel?.id === x.id ? "border-slate-900" : ""}`}><b>{x.title}</b> {exp(x.expiresOn)}<div className="text-sm text-slate-500">{CAT[x.category]}{x.reference && ` · ${x.reference}`} · {x.versions.length} copy(ies)</div></Link>)}</div>
        <div>
          {sel && <div className="card mb-4"><h2 className="font-semibold">{sel.title}</h2><p className="text-sm text-slate-500">{CAT[sel.category]} {sel.reference && `· ${sel.reference}`} {exp(sel.expiresOn)}</p>
            <h3 className="mt-3 text-sm font-semibold">Copies (newest first)</h3>{sel.versions.map((v, i) => <div key={v.id} className="flex justify-between border-b py-1 text-sm"><span>{i === 0 ? <b>Current</b> : "Older"} · {v.note} · {v.byName}, {when(v.createdAt)}</span><a className="underline" href={`/files/${v.attachmentId}`} target="_blank">Open</a></div>)}
            {manage && <><form action={addVersionAction} encType="multipart/form-data" className="mt-3 grid gap-2"><input type="hidden" name="id" value={sel.id} /><input type="file" name="file" required className="inp" /><input name="note" placeholder="What changed (e.g. renewed)" className="inp" /><Field label="New expiry date (if renewed)"><input type="date" name="expiresOn" className="inp" /></Field><button className="btn-sec">Add new copy</button></form>
              <form action={documentAccessAction} className="mt-3 grid gap-2"><input type="hidden" name="id" value={sel.id} /><h3 className="text-sm font-semibold">Who may open it (management always can)</h3><Roles chosen={sel.allowedRoles as string[]} /><select name="responsibleId" defaultValue={sel.responsibleId ?? ""} className="inp"><option value="">Person responsible for renewal…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button className="btn-sec">Save access</button></form>
              <form action={archiveDocumentAction} className="mt-3"><input type="hidden" name="id" value={sel.id} /><button className="btn-sec">Archive</button></form></>}</div>}
          {manage && <form action={addDocumentAction} encType="multipart/form-data" className="card grid gap-3"><h2 className="font-semibold">Add a document</h2><Field label="Kind"><select name="category" className="inp">{Object.entries(CAT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field><Field label="Name"><input name="title" required className="inp" /></Field><Field label="Number / reference"><input name="reference" className="inp" /></Field><Field label="Expires on"><input type="date" name="expiresOn" className="inp" /></Field><Field label="Remind this many days before (blank = hotel setting)"><input name="remindDays" inputMode="numeric" className="inp" /></Field><Field label="Person responsible"><select name="responsibleId" className="inp"><option value="">—</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field><Field label="Who may open it"><Roles chosen={[]} /></Field><Field label="File"><input type="file" name="file" required className="inp" /></Field><button className="btn">Save document</button></form>}
        </div>
      </div>
    </Shell>
  );
}
