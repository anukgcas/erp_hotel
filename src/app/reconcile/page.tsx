import { prisma } from "@/core/db";
import { getConnectivity } from "@/core/connectivity";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Section, day, inr, when } from "@/lib/ui";
import * as ov from "@/modules/oversight";
import { checkNetNowAction, reviewOutageAction, sendWaitingAction } from "../actions2";

export const dynamic = "force-dynamic";

export default async function Reconcile({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("reconcile:manage"); const q = await searchParams;
  const st = await getConnectivity();
  const outages = await prisma.outage.findMany({ orderBy: { startedAt: "desc" }, take: 5 });
  const reports = await Promise.all(outages.map((o) => ov.outageReport(o.id)));
  return (
    <Shell user={u} title="After an internet outage: what to reconcile" err={q.err} ok={q.ok}>
      <div className={`card mb-4 ${st.online ? "" : "border-red-400 bg-red-50"}`}>
        <b>{st.online ? "Internet is working." : "Internet is DOWN. Travel websites are not being updated."}</b> <span className="text-sm text-slate-500">Since {when(st.since)}</span>
        <div className="mt-2 flex gap-2"><form action={checkNetNowAction}><button className="btn-sec">Check now</button></form><form action={sendWaitingAction}><button className="btn-sec">Send waiting updates and messages</button></form></div>
      </div>
      {reports.length === 0 && <div className="card text-slate-500">No outage recorded yet.</div>}
      {reports.map((r) => (
        <section key={r.outage.id} className="card mb-6">
          <h2 className="mb-1 text-lg font-semibold">Outage from {when(r.outage.startedAt)} {r.ongoing ? <Badge tone="red">still down</Badge> : <>to {when(r.outage.endedAt)} {r.outage.reviewedAt ? <Badge tone="green">reviewed</Badge> : <Badge tone="amber">to review</Badge>}</>}</h2>
          <Section title="Check these, in order">
            <ol className="list-decimal space-y-1 pl-5 text-sm">{r.checklist.map((c) => <li key={c}>{c}</li>)}</ol>
          </Section>
          <Section title="What is waiting or changed">
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {r.pendingOta.length === 0 ? <li>No room updates waiting for travel websites.</li> : r.pendingOta.map((p) => <li key={p.channel}><b>{p.channel}</b>: {p.count} room/price update(s) not yet sent</li>)}
              {r.failedOta > 0 && <li className="text-red-700">{r.failedOta} update(s) gave up after many tries. Send them again from Online bookings.</li>}
              <li>{r.pendingWhatsApp} WhatsApp message(s) waiting to be sent</li>
              <li>{r.otaWaitingToBePulled} online booking(s) waiting to be pulled in</li>
              <li>{r.otaConflicts.length} online booking(s) that could not be placed (conflicts)</li>
            </ul>
          </Section>
          <Section title={`Bookings made at the desk during the outage (${r.bookingsMade.length}): check none was sold online too`}>
            {r.bookingsMade.length === 0 ? <p className="text-sm text-slate-500">None.</p> : <ul className="text-sm">{r.bookingsMade.map((b) => <li key={b.id}>{b.ref} · {b.guest.name} · rooms {b.rooms.map((x) => x.room.number).join(", ")} · {day(b.checkIn)}→{day(b.checkOut)}</li>)}</ul>}
          </Section>
          <Section title={`Rate / room changes made (${r.rateChanges.length})`}>
            {r.rateChanges.length === 0 ? <p className="text-sm text-slate-500">None.</p> : <ul className="text-sm">{r.rateChanges.map((c) => <li key={c.id}>{when(c.at)} · {day(c.date)} · {c.oldRate ? inr(c.oldRate) : "-"} → {c.newRate ? inr(c.newRate) : "-"}{c.newClosed ? " (closed)" : ""} · {c.changedByName}</li>)}</ul>}
          </Section>
          <Section title={`Check-ins, check-outs and cancellations (${r.bookingChanges.length})`}>
            {r.bookingChanges.length === 0 ? <p className="text-sm text-slate-500">None.</p> : <ul className="text-sm">{r.bookingChanges.map((c) => <li key={String(c.id)}>{when(c.at)} · {c.action} · {c.actorName}</li>)}</ul>}
          </Section>
          {!r.ongoing && !r.outage.reviewedAt && (
            <form action={reviewOutageAction} className="flex gap-2"><input type="hidden" name="id" value={r.outage.id} /><input name="notes" required placeholder="What you checked / fixed" className="inp" /><button className="btn">Mark as reviewed</button></form>)}
          {r.outage.notes && <p className="text-sm">Notes: {r.outage.notes}</p>}
        </section>))}
    </Shell>
  );
}
