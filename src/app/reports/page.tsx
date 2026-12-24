import { todayStr } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { inr } from "@/lib/ui";
import * as ov from "@/modules/oversight";

export const dynamic = "force-dynamic";

export default async function Reports({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const u = await pageUser("reports:view"); const q = await searchParams;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.date ?? "") ? q.date! : todayStr();
  const r: any = await ov.dailyReport(date);
  const Box = ({ k, v }: { k: string; v: string }) => <div className="card"><div className="text-2xl font-bold">{v}</div><div className="text-sm text-slate-500">{k}</div></div>;
  return (
    <Shell user={u} title={`Daily report · ${date}`}>
      <form className="mb-4 flex gap-2"><input type="date" name="date" defaultValue={date} className="inp !w-48" /><button className="btn-sec">Show</button></form>
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
        <Box k="Rooms sold" v={`${r.roomsSold} of ${r.totalRooms}`} /><Box k="Occupancy" v={`${r.occupancyPct.toFixed(1)}%`} /><Box k="Room revenue" v={inr(r.roomRevenue)} /><Box k="Average room rate" v={inr(r.arr)} />
        <Box k="Revenue per available room" v={inr(r.revPar)} /><Box k="Restaurant sales" v={inr(r.restaurantSales)} /><Box k="Bar sales" v={inr(r.barSales)} /><Box k="Arrivals / departures" v={`${r.arrivals} / ${r.departures}`} />
      </div>
      <h2 className="mb-2 mt-6 font-semibold">Money collected</h2>
      <div className="card">{Object.keys(r.collected).length === 0 ? "Nothing collected." : Object.entries(r.collected as Record<string, any>).map(([m, v]) => <div key={m} className="flex justify-between border-b border-slate-100 py-1"><span>{m}</span><b>{inr(v)}</b></div>)}</div>
      <p className="mt-4 text-sm text-slate-400">Sales are before tax. Room revenue counts nights stayed.</p>
    </Shell>
  );
}
