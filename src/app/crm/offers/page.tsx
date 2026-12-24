import Link from "next/link";
import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Section, day, inr } from "@/lib/ui";
import { crm } from "@/modules";
import { createOfferAction, sendOfferAction } from "../../actions4";

export const dynamic = "force-dynamic";

export default async function Offers({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("crm:offers"); const q = await searchParams;
  const [offers, results] = await Promise.all([prisma.offer.findMany({ orderBy: { createdAt: "desc" }, take: 30 }), crm.offerResults()]);
  const previews = await Promise.all(offers.filter((o) => o.status === "DRAFT").map(async (o) => ({ o, n: (await crm.eligibleGuests(o.audience as any)).length })));
  return (
    <Shell user={u} title="Offers" err={q.err} ok={q.ok}>
      <p className="mb-4"><Link href="/crm" className="underline">← Guests</Link></p>
      <form action={createOfferAction} className="card mb-6 grid gap-3 sm:grid-cols-4"><h2 className="font-semibold sm:col-span-4">New offer. It goes only to guests who agreed to offers and have not opted out.</h2>
        <div className="sm:col-span-2"><Field label="Title"><input name="title" required className="inp" /></Field></div><Field label="Valid from"><input type="date" name="validFrom" required className="inp" /></Field><Field label="Valid to"><input type="date" name="validTo" required className="inp" /></Field>
        <div className="sm:col-span-2"><Field label="Message the guest reads"><input name="message" required className="inp" /></Field></div><Field label="What the guest gets"><input name="benefit" required placeholder="10% off the room" className="inp" /></Field><Field label="Code (blank = automatic)"><input name="code" className="inp" /></Field>
        <h3 className="text-sm font-semibold sm:col-span-4">Who gets it (leave blank for everyone who agreed)</h3>
        <Field label="At least this many visits"><input name="minVisits" inputMode="numeric" className="inp" /></Field><Field label="Spent at least ₹"><input name="minSpend" inputMode="numeric" className="inp" /></Field><Field label="Not seen for … days"><input name="lapsedDays" inputMode="numeric" className="inp" /></Field><Field label="Has at least … points"><input name="minPoints" inputMode="numeric" className="inp" /></Field>
        <Field label="Guests of"><select name="source" className="inp"><option value="ANY">Hotel or restaurant</option><option value="HOTEL">Hotel guests</option><option value="RESTAURANT">Restaurant guests</option></select></Field><div className="flex items-end"><button className="btn w-full">Save offer</button></div></form>
      {previews.map(({ o, n }) => <div key={o.id} className="card mb-2 flex flex-wrap items-center justify-between gap-2"><span><b>{o.title}</b> <Badge tone="amber">draft</Badge> · {o.code} · {day(o.validFrom)} to {day(o.validTo)}<br /><span className="text-sm text-slate-500">Will go to {n} guest(s) now.</span></span><form action={sendOfferAction}><input type="hidden" name="id" value={o.id} /><button className="btn">Send on WhatsApp</button></form></div>)}
      <Section title="Which offers brought guests back">
        {results.length === 0 ? <p className="text-slate-500">No offers sent yet.</p> : <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Offer</th><th className="th text-right">Sent</th><th className="th text-right">Came back during the offer</th><th className="th text-right">Rate</th><th className="th text-right">Used the code</th><th className="th text-right">Spent by those guests</th></tr></thead><tbody>{results.map((r) => <tr key={r.offer.id}><td className="td">{r.offer.title}<br /><span className="text-xs text-slate-500">{r.offer.code}</span></td><td className="td text-right">{r.sent}</td><td className="td text-right">{r.cameBack}</td><td className="td text-right">{r.rate}%</td><td className="td text-right">{r.redeemed}</td><td className="td text-right">{inr(r.spendFromReturning)}</td></tr>)}</tbody></table></div>}
        <p className="mt-2 text-xs text-slate-500">“Came back” counts guests who got the offer and then stayed or ate here within its dates. They may have come anyway; “used the code” is the sure count.</p>
      </Section>
    </Shell>
  );
}
