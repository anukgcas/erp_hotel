import Link from "next/link";
import { todayStr } from "@/core/dates";
import { pageUser } from "@/lib/session";
import { Shell } from "@/lib/shell";
import * as hk from "@/modules/housekeeping";
import { occupancyCountAction } from "../../actions2";

export const dynamic = "force-dynamic";

export default async function Count({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("hk:count"); const q = await searchParams;
  const rooms = await hk.countSheet();
  return (
    <Shell user={u} title="Count occupied rooms" err={q.err} ok={q.ok}>
      <p className="mb-4"><Link href="/housekeeping" className="underline">← Housekeeping</Link></p>
      <p className="mb-3 text-slate-600">Walk the floors and tick the rooms that have a guest inside. You do not see what the front desk shows; differences are flagged for the manager.</p>
      <form action={occupancyCountAction}>
        <input type="hidden" name="date" value={todayStr()} /><input type="hidden" name="session" value="1" />
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-8">
          {rooms.map((r) => <label key={r.id} className="card flex min-h-16 cursor-pointer items-center justify-center gap-2 !p-3 text-lg font-bold has-[:checked]:border-blue-500 has-[:checked]:bg-blue-50"><input type="checkbox" name={`occ_${r.id}`} value="yes" className="h-5 w-5" />{r.number}</label>)}
        </div>
        <button className="btn mt-4 w-full sm:w-auto">Submit count</button>
      </form>
    </Shell>
  );
}
