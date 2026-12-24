import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, when } from "@/lib/ui";
import { tickAction, taskPhotoAction, completeTaskAction, verifyTaskAction, openTaskChatAction } from "../../actions4";

export const dynamic = "force-dynamic";

export default async function TaskPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("tasks:do"); const { id } = await params; const q = await searchParams;
  const t = await prisma.task.findUnique({ where: { id } }); if (!t) notFound();
  const items = t.items as { text: string; done: boolean }[]; const photos = t.photoIds as string[];
  const names = new Map((await prisma.user.findMany({ select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  const open = t.status === "OPEN";
  return (
    <Shell user={u} title={`${t.title} (${t.number})`} err={q.err} ok={q.ok}>
      <p className="mb-4"><Link href="/tasks" className="underline">← Tasks</Link> <Badge tone={open ? "amber" : t.status === "DONE" ? "blue" : "green"}>{t.status}</Badge> due {when(t.dueAt)} · {t.assigneeId ? `for ${names.get(t.assigneeId)}` : "nobody assigned yet"}</p>
      {t.returnedNote && <div className="card mb-4 border-red-300 bg-red-50">Sent back: {t.returnedNote}</div>}
      <div className="card mb-4">
        {items.map((it, i) => <form key={i} action={tickAction} className="flex items-center gap-3 border-b py-2 last:border-0"><input type="hidden" name="id" value={id} /><input type="hidden" name="idx" value={i} /><input type="hidden" name="done" value={it.done ? "no" : "yes"} />{open ? <button className="btn-sec !min-h-12 w-14 text-xl" aria-label="Tick">{it.done ? "✓" : "○"}</button> : <span className="w-14 text-center text-xl">{it.done ? "✓" : "○"}</span>}<span className={`text-lg ${it.done ? "text-slate-400 line-through" : ""}`}>{it.text}</span></form>)}
      </div>
      {(t.photoRequired || photos.length > 0) && <div className="card mb-4"><h2 className="mb-2 font-semibold">Photos {t.photoRequired && <span className="text-sm font-normal text-slate-500">(required)</span>}</h2><div className="mb-2 flex flex-wrap gap-2">{photos.map((p) => <a key={p} href={`/files/${p}`} target="_blank"><img src={`/files/${p}`} alt="Task photo" className="h-24 rounded-lg border" /></a>)}</div>{open && <form action={taskPhotoAction} encType="multipart/form-data" className="flex gap-2"><input type="hidden" name="id" value={id} /><input type="file" name="photo" accept="image/*" capture="environment" required className="inp" /><button className="btn-sec">Add photo</button></form>}</div>}
      {open && <form action={completeTaskAction} className="card mb-4 flex flex-wrap items-end gap-2"><input type="hidden" name="id" value={id} /><div className="grow"><Field label="Note (optional)"><input name="note" className="inp" /></Field></div><button className="btn">Mark as done</button></form>}
      {t.status === "DONE" && can(u, "tasks:verify") && t.completedById !== u.id && <div className="card mb-4"><h2 className="mb-2 font-semibold">Check the work</h2>{t.note && <p className="mb-2">Note: {t.note}</p>}<div className="flex flex-wrap gap-2"><form action={verifyTaskAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="ok" value="yes" /><button className="btn">Accept</button></form><form action={verifyTaskAction} className="flex gap-2"><input type="hidden" name="id" value={id} /><input type="hidden" name="ok" value="no" /><input name="note" required placeholder="What must be done again" className="inp" /><button className="btn-sec">Send back</button></form></div></div>}
      {t.status === "VERIFIED" && <p className="mb-4 text-slate-500">Checked by {names.get(t.verifiedById ?? "")} on {when(t.verifiedAt)}.</p>}
      <form action={openTaskChatAction}><input type="hidden" name="id" value={id} /><button className="btn-sec">Talk about this task</button></form>
    </Shell>
  );
}
