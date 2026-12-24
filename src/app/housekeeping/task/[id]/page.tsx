import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell } from "@/lib/shell";
import * as hk from "@/modules/housekeeping";
import { startTaskAction, tickAction, taskPhotoAction, completeTaskAction } from "../../../actions2";

export const dynamic = "force-dynamic";

export default async function Task({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("hk:view"); const { id } = await params; const q = await searchParams;
  const raw = await prisma.hkTask.findUnique({ where: { id } });
  if (!raw) notFound();
  const t = { ...raw, room: raw.roomId ? await prisma.room.findUnique({ where: { id: raw.roomId }, select: { number: true } }) : null };
  const run = t.checklistRunId ? await prisma.checklistRun.findUnique({ where: { id: t.checklistRunId }, include: { template: true } }) : null;
  const items = (run?.template.items ?? []) as { text: string; photoRequired: boolean }[];
  const answers = (run?.answers ?? []) as { idx: number; done: boolean; attachmentId?: string }[];
  const mine = t.assigneeId === u.id;
  return (
    <Shell user={u} title={`${hk.taskLabel(t)} · ${t.status.replace("_", " ").toLowerCase()}`} err={q.err} ok={q.ok}>
      <p className="mb-4"><Link href="/housekeeping" className="underline">← Housekeeping</Link></p>
      {t.status === "ASSIGNED" && mine && <form action={startTaskAction}><input type="hidden" name="id" value={t.id} /><button className="btn w-full text-xl sm:w-auto">Start cleaning</button></form>}
      {t.status === "ASSIGNED" && !mine && <p className="card">Assigned to someone else.</p>}
      {run && items.map((it, i) => { const a = answers.find((x) => x.idx === i); return (
        <div key={i} className="card mb-2 flex flex-wrap items-center gap-3">
          <form action={tickAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="idx" value={i} /><input type="hidden" name="done" value={a?.done ? "no" : "yes"} /><button disabled={!mine || t.status !== "IN_PROGRESS"} className={`h-12 w-12 rounded-lg border-2 text-2xl ${a?.done ? "border-green-600 bg-green-600 text-white" : "border-slate-400"}`} aria-label={a?.done ? "Untick" : "Tick"}>{a?.done ? "✓" : ""}</button></form>
          <span className="flex-1 text-lg">{it.text}</span>
          {it.photoRequired && (a?.attachmentId ? <a className="underline" href={`/files/${a.attachmentId}`} target="_blank">Photo ✓</a> : t.status === "IN_PROGRESS" && mine ? (
            <form action={taskPhotoAction} encType="multipart/form-data" className="flex gap-2"><input type="hidden" name="id" value={t.id} /><input type="hidden" name="idx" value={i} /><input type="file" name="photo" accept="image/*" capture="environment" required /><button className="btn-sec">Upload photo</button></form>) : <span className="text-sm text-slate-500">photo needed</span>)}
        </div>); })}
      {t.status === "IN_PROGRESS" && mine && <form action={completeTaskAction} className="mt-4"><input type="hidden" name="id" value={t.id} /><button className="btn w-full text-xl sm:w-auto">Finished: send for inspection</button></form>}
      {t.inspectionNote && <p className="mt-4 card">Supervisor note: {t.inspectionNote}</p>}
    </Shell>
  );
}
