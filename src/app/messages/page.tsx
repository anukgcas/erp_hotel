import Link from "next/link";
import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Empty, when } from "@/lib/ui";
import { messaging } from "@/modules";
import { sendMessageAction, startDirectAction } from "../actions4";

export const dynamic = "force-dynamic";

export default async function Messages({ searchParams }: { searchParams: Promise<{ c?: string; q?: string; err?: string; ok?: string }> }) {
  const u = await pageUser("msg:use"); const q = await searchParams;
  await messaging.syncDepartmentChannels();
  const [convs, people, results] = await Promise.all([messaging.conversationsFor(u.id), prisma.user.findMany({ where: { active: true, id: { not: u.id } }, orderBy: { name: "asc" } }), q.q ? messaging.searchMessages(u, q.q) : []]);
  const open = q.c ? convs.find((c) => c.conv.id === q.c) : null;
  const msgs = open ? await messaging.messagesIn(u, open.conv.id) : [];
  const title = new Map(convs.map((c) => [c.conv.id, c.title]));
  return (
    <Shell user={u} title="Messages" err={q.err} ok={q.ok}>
      <div className="grid gap-4 lg:grid-cols-3">
        <div>
          <form className="mb-3 flex gap-2"><input name="q" defaultValue={q.q} placeholder="Search past messages" className="inp" /><button className="btn-sec">Search</button></form>
          <form action={startDirectAction} className="mb-3 flex gap-2"><select name="userId" className="inp">{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button className="btn-sec">Chat</button></form>
          <Link href="/messages/announcements" className="card mb-2 block font-medium">Announcements →</Link>
          {convs.map((c) => <Link key={c.conv.id} href={`/messages?c=${c.conv.id}`} className={`card mb-2 block ${open?.conv.id === c.conv.id ? "border-slate-900" : ""}`}><div className="flex justify-between"><b>{c.title}</b>{c.unread > 0 && <span className="rounded-full bg-red-600 px-2 text-xs text-white">{c.unread}</span>}</div><div className="truncate text-sm text-slate-500">{c.last ? `${c.last.senderName}: ${c.last.body || "file"}` : "No messages yet"}</div></Link>)}
        </div>
        <div className="lg:col-span-2">
          {q.q && <div className="card mb-4"><h2 className="mb-2 font-semibold">Search results for “{q.q}”</h2>{results.length === 0 ? <p className="text-slate-500">Nothing found.</p> : results.map((m) => <Link key={m.id} href={`/messages?c=${m.convId}`} className="block border-b py-1 text-sm"><b>{m.senderName}</b> in {title.get(m.convId)} · {when(m.createdAt)}<br />{m.body}</Link>)}</div>}
          {open ? (<div className="card"><h2 className="mb-2 font-semibold">{open.title}</h2>
            <div className="mb-3 max-h-[28rem] space-y-2 overflow-y-auto">{msgs.map((m) => <div key={m.id} className={`rounded-lg p-2 ${m.senderId === u.id ? "ml-8 bg-slate-100" : "mr-8 bg-blue-50"}`}><div className="text-xs text-slate-500">{m.senderName} · {when(m.createdAt)}</div>{m.body}{m.attachmentId && <div><a className="underline" href={`/files/${m.attachmentId}`} target="_blank">Open file</a></div>}</div>)}{msgs.length === 0 && <p className="text-slate-500">No messages yet.</p>}</div>
            {open.title.startsWith("Notices") ? <p className="text-sm text-slate-500">Notices from the system. You cannot reply here.</p> : <form action={sendMessageAction} encType="multipart/form-data" className="flex flex-wrap gap-2"><input type="hidden" name="convId" value={open.conv.id} /><div className="grow"><Field label="Message"><input name="body" className="inp" /></Field></div><Field label="File"><input type="file" name="file" className="inp" /></Field><div className="flex items-end"><button className="btn">Send</button></div></form>}</div>)
            : !q.q && <Empty>Choose a chat, or start one with a person.</Empty>}
        </div>
      </div>
    </Shell>
  );
}
