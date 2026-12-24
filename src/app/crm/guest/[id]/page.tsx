import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Section, day, inr, when } from "@/lib/ui";
import { crm } from "@/modules";
import { saveGuestAction, consentAction, rewardAdjustAction } from "../../../actions4";

export const dynamic = "force-dynamic";

export default async function GuestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("crm:view"); const { id } = await params; const q = await searchParams;
  if (!(await prisma.guest.findUnique({ where: { id } }))) notFound();
  const p = await crm.guestProfile(id); const g = p.guest;
  return (
    <Shell user={u} title={g.name} err={q.err} ok={q.ok}>
      <p className="mb-4"><Link href="/crm" className="underline">← Guests</Link></p>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <div className="card"><div className="text-3xl font-bold">{p.stats.visits}</div><div className="text-slate-500">Visits ({p.stats.hotelVisits} hotel, {p.stats.restaurantVisits} restaurant)</div></div>
        <div className="card"><div className="text-3xl font-bold">{inr(p.stats.spend)}</div><div className="text-slate-500">Total spent</div></div>
        <div className="card"><div className="text-3xl font-bold">{p.stats.lastVisit ? day(p.stats.lastVisit) : "—"}</div><div className="text-slate-500">Last visit</div></div>
        <div className="card"><div className="text-3xl font-bold">{p.points}</div><div className="text-slate-500">Reward points</div></div>
      </div>
      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <form action={saveGuestAction} className="card grid gap-3 sm:grid-cols-2"><input type="hidden" name="id" value={id} /><Field label="Name"><input name="name" defaultValue={g.name} className="inp" disabled={!can(u, "crm:manage")} /></Field><Field label="Phone"><input name="phone" defaultValue={g.phone ?? ""} className="inp" disabled={!can(u, "crm:manage")} /></Field><Field label="Email"><input name="email" defaultValue={g.email ?? ""} className="inp" disabled={!can(u, "crm:manage")} /></Field>{can(u, "crm:manage") && <div className="flex items-end"><button className="btn w-full">Save</button></div>}</form>
        <div className="card"><h2 className="mb-2 font-semibold">Offers on WhatsApp {g.optedOutAt ? <Badge tone="red">opted out</Badge> : g.whatsappConsent ? <Badge tone="green">agreed</Badge> : <Badge tone="slate">not asked</Badge>}</h2>
          <p className="mb-2 text-sm text-slate-500">Offers are sent only if the guest has agreed. Booking confirmations and bills are separate and do not need this.</p>
          {can(u, "crm:manage") && <div className="flex gap-2">{!g.whatsappConsent && <form action={consentAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="agreed" value="yes" /><button className="btn">The guest agreed</button></form>}{g.whatsappConsent && <form action={consentAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="agreed" value="no" /><button className="btn-sec">Stop offers (guest asked)</button></form>}</div>}</div>
      </div>
      <Section title="Reward points">
        {can(u, "crm:rewards") && <form action={rewardAdjustAction} className="card mb-3 grid gap-2 sm:grid-cols-5"><input type="hidden" name="id" value={id} /><Field label="Points"><input name="points" required inputMode="numeric" className="inp" /></Field><Field label="Add or use"><select name="dir" className="inp"><option value="add">Add</option><option value="use">Use</option></select></Field><div className="sm:col-span-2"><Field label="Reason"><input name="reason" required className="inp" /></Field></div><div className="flex items-end"><button className="btn w-full">Ask for approval</button></div></form>}
        {p.history.map((h) => <div key={h.id} className="flex justify-between border-b py-1 text-sm"><span>{when(h.createdAt)} · {h.reason} <span className="text-slate-400">({h.kind.toLowerCase()})</span></span><b className={h.points < 0 ? "text-red-700" : "text-green-700"}>{h.points > 0 ? "+" : ""}{h.points}</b></div>)}
        {p.history.length === 0 && <p className="text-slate-500">No points yet. Points are earned by the rules in Settings → Reward rules.</p>}
      </Section>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Hotel stays">{p.bookings.map((b) => <Link key={b.id} href={`/frontoffice/booking/${b.id}`} className="card mb-1 block">{b.ref} · {day(b.checkIn)} to {day(b.checkOut)} · {b.status.replace("_", " ")}</Link>)}{p.bookings.length === 0 && <p className="text-slate-500">None.</p>}</Section>
        <Section title="Restaurant and bar bills">{p.bills.map(({ bill, total }) => <div key={bill.id} className="card mb-1 flex justify-between"><span>{bill.number} · {bill.outlet} · {bill.closedAt ? day(bill.closedAt) : ""}</span><b>{inr(total)}</b></div>)}{p.bills.length === 0 && <p className="text-slate-500">None linked. Add the guest's phone on the bill.</p>}</Section>
        <Section title="Offers sent">{p.sends.map((s) => <div key={s.id} className="card mb-1">{s.offer.title} <span className="text-xs text-slate-500">{when(s.sentAt)}</span></div>)}{p.sends.length === 0 && <p className="text-slate-500">None.</p>}</Section>
        <Section title="Complaints and incidents">{p.cases.map((c) => <Link key={c.id} href={`/cases?id=${c.id}`} className="card mb-1 block">{c.number} · {c.title} <Badge tone={c.status === "RESOLVED" ? "green" : "amber"}>{c.status}</Badge></Link>)}{p.cases.length === 0 && <p className="text-slate-500">None.</p>}</Section>
      </div>
    </Shell>
  );
}
