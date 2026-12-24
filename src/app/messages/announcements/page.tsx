import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, when } from "@/lib/ui";
import { messaging } from "@/modules";
import { announceAction, ackAnnouncementAction } from "../../actions4";

export const dynamic = "force-dynamic";

export default async function Announcements({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("msg:use"); const q = await searchParams; const send = can(u, "msg:announce");
  const [list, depts] = await Promise.all([messaging.announcementsFor(u), prisma.department.findMany({ orderBy: { name: "asc" } })]);
  const status = send ? new Map(await Promise.all(list.map(async (a) => [a.announcement.id, await messaging.announcementStatus(a.announcement.id)] as const))) : new Map();
  return (
    <Shell user={u} title="Announcements" err={q.err} ok={q.ok}>
      <p className="mb-4"><Link href="/messages" className="underline">← Messages</Link></p>
      {send && <form action={announceAction} className="card mb-6 grid gap-3 sm:grid-cols-3"><h2 className="font-semibold sm:col-span-3">New announcement</h2><Field label="Title"><input name="title" required className="inp" /></Field><Field label="To"><select name="departmentId" className="inp"><option value="">Everyone</option>{depts.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field><div className="sm:col-span-3"><Field label="Announcement"><textarea name="body" rows={3} required className="inp" /></Field></div><div><button className="btn">Send</button></div></form>}
      {list.length === 0 ? <Empty>No announcements.</Empty> : list.map(({ announcement: a, acknowledged }) => { const st = status.get(a.id); return (
        <div key={a.id} className={`card mb-3 ${acknowledged ? "" : "border-amber-300 bg-amber-50"}`}><div className="flex flex-wrap justify-between gap-2"><b>{a.title}</b><span className="text-xs text-slate-500">{a.createdByName} · {when(a.createdAt)}</span></div><p className="my-1">{a.body}</p>
          {acknowledged ? <Badge tone="green">You acknowledged</Badge> : <form action={ackAnnouncementAction}><input type="hidden" name="id" value={a.id} /><button className="btn">I have read this</button></form>}
          {st && <p className="mt-2 text-sm text-slate-600">Acknowledged: {st.acknowledged.map((x: any) => x.userName).join(", ") || "nobody yet"}.<br /><span className={st.waiting.length ? "text-red-700" : ""}>Waiting: {st.waiting.map((x: any) => x.name).join(", ") || "none"}</span></p>}</div>); })}
    </Shell>
  );
}
