import Link from "next/link";
import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, day, inr } from "@/lib/ui";
import { crm } from "@/modules";

export const dynamic = "force-dynamic";

export default async function Crm({ searchParams }: { searchParams: Promise<{ q?: string; err?: string; ok?: string }> }) {
  const u = await pageUser("crm:view"); const q = await searchParams;
  const found = q.q ? await crm.searchGuests(q.q) : [];
  const stats = await crm.guestStats(found.map((g) => g.id));
  const top = !q.q ? [...(await crm.guestStats()).entries()].sort((a, b) => b[1].spend.comparedTo(a[1].spend)).slice(0, 15) : [];
  const names = new Map((await prisma.guest.findMany({ where: { id: { in: top.map(([id]) => id) } } })).map((g) => [g.id, g]));
  return (
    <Shell user={u} title="Guests" err={q.err} ok={q.ok}>
      <form className="mb-4 flex flex-wrap items-end gap-2"><Field label="Find a guest by name or phone"><input name="q" defaultValue={q.q} className="inp" /></Field><button className="btn">Search</button><Link href="/crm/offers" className="btn-sec">Offers</Link></form>
      {q.q && (found.length === 0 ? <Empty>No guest found.</Empty> : <div className="card overflow-x-auto p-0"><table className="w-full"><tbody>{found.map((g) => { const s = stats.get(g.id); return <tr key={g.id}><td className="td"><Link className="underline" href={`/crm/guest/${g.id}`}>{g.name}</Link></td><td className="td">{g.phone}</td><td className="td">{s?.visits ?? 0} visits</td><td className="td text-right">{inr(s?.spend ?? 0)}</td></tr>; })}</tbody></table></div>)}
      {!q.q && <><h2 className="mb-2 font-semibold">Top guests by spending</h2>{top.length === 0 ? <Empty>No visits recorded yet.</Empty> : <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Guest</th><th className="th">Visits</th><th className="th">Last visit</th><th className="th text-right">Spent</th><th className="th">Offers</th></tr></thead><tbody>{top.map(([id, s]) => { const g = names.get(id); return <tr key={id}><td className="td"><Link className="underline" href={`/crm/guest/${id}`}>{g?.name}</Link><br /><span className="text-xs text-slate-500">{g?.phone}</span></td><td className="td">{s.visits} <span className="text-xs text-slate-500">({s.hotelVisits} hotel, {s.restaurantVisits} restaurant)</span></td><td className="td">{s.lastVisit ? day(s.lastVisit) : "—"}</td><td className="td text-right">{inr(s.spend)}</td><td className="td">{g?.optedOutAt ? <Badge tone="red">opted out</Badge> : g?.whatsappConsent ? <Badge tone="green">agreed</Badge> : <Badge tone="slate">not asked</Badge>}</td></tr>; })}</tbody></table></div>}</>}
    </Shell>
  );
}
