import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { d, todayStr, addDays, iso } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, day, inr, when } from "@/lib/ui";
import * as ota from "@/modules/ota";
import { setInventoryAction, pullOtaAction, fullSyncAction, sendWaitingAction } from "../actions2";

export const dynamic = "force-dynamic";

export default async function Ota({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("ota:view"); const q = await searchParams;
  const [status, types, changes, online] = await Promise.all([
    ota.channelStatus(), prisma.roomType.findMany({ orderBy: { code: "asc" } }),
    prisma.channelRateChange.findMany({ orderBy: { id: "desc" }, take: 10 }),
    prisma.booking.findMany({ where: { source: "OTA" }, include: { guest: true, channel: true }, orderBy: { createdAt: "desc" }, take: 10 }),
  ]);
  const manage = can(u, "ota:manage"); const today = todayStr();
  return (
    <Shell user={u} title="Online booking manager" err={q.err} ok={q.ok}>
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        {status.map((s) => (
          <div key={s.channel.id} className={`card ${s.pending > 0 ? "border-amber-300 bg-amber-50" : ""}`}>
            <div className="flex items-center justify-between"><b className="text-lg">{s.channel.name}</b>{s.pending > 0 ? <Badge tone="amber">{s.pending} waiting</Badge> : <Badge tone="green">Up to date</Badge>}</div>
            <p className="text-sm text-slate-500">Last update accepted: {s.channel.lastOkAt ? when(s.channel.lastOkAt) : "never"}</p>
            {s.lastError && <p className="text-sm text-red-700">Problem: {s.lastError}</p>}
          </div>))}
      </div>
      <div className="mb-6 flex flex-wrap gap-2">
        {manage && <form action={pullOtaAction}><button className="btn">Pull new online bookings</button></form>}
        <form action={sendWaitingAction}><button className="btn-sec">Send waiting updates</button></form>
        {manage && <form action={fullSyncAction}><button className="btn-sec">Send everything again</button></form>}
      </div>
      {manage && (
        <form action={setInventoryAction} className="card mb-6 grid gap-3 sm:grid-cols-6">
          <h2 className="font-semibold sm:col-span-6">Change what a website sells</h2>
          <Field label="Website"><select name="channelId" className="inp">{status.map((s) => <option key={s.channel.id} value={s.channel.id}>{s.channel.name}</option>)}</select></Field>
          <Field label="Room type"><select name="roomTypeId" className="inp">{types.map((t) => <option key={t.id} value={t.id}>{t.code}</option>)}</select></Field>
          <Field label="From"><input type="date" name="from" defaultValue={today} className="inp" /></Field>
          <Field label="To (incl.)"><input type="date" name="to" defaultValue={iso(addDays(d(today), 6))} className="inp" /></Field>
          <Field label="Price ₹ (blank = ours)"><input name="rate" inputMode="decimal" className="inp" /></Field>
          <Field label="Max rooms to offer"><input name="maxOffer" inputMode="numeric" className="inp" /></Field>
          <Field label="Stop selling?"><select name="closed" className="inp"><option value="no">No</option><option value="yes">Yes, close</option></select></Field>
          <div className="flex items-end sm:col-span-2"><button className="btn w-full">Save and queue update</button></div>
        </form>)}
      <h2 className="mb-2 font-semibold">Recent online bookings</h2>
      <div className="card mb-6 overflow-x-auto p-0"><table className="w-full"><tbody>{online.length === 0 ? <tr><td className="td text-slate-500">None yet.</td></tr> : online.map((b) => <tr key={b.id}><td className="td">{b.ref}</td><td className="td">{b.guest.name}</td><td className="td">{b.channel?.name}</td><td className="td">{b.externalRef}</td></tr>)}</tbody></table></div>
      <h2 className="mb-2 font-semibold">Recent price / availability changes</h2>
      <div className="card overflow-x-auto p-0"><table className="w-full"><tbody>{changes.map((c) => <tr key={c.id}><td className="td">{when(c.at)}</td><td className="td">{c.changedByName}</td><td className="td text-xs">{day(c.date)}: {c.oldRate ? inr(c.oldRate) : "-"} → {c.newRate ? inr(c.newRate) : "-"}{c.newClosed ? " (closed)" : ""}</td></tr>)}</tbody></table></div>
    </Shell>
  );
}
