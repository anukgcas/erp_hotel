import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { inr, when } from "@/lib/ui";
import * as fo from "@/modules/frontoffice";
import { openShiftAction, closeShiftAction } from "../actions2";

export const dynamic = "force-dynamic";
const DESKS = [["FRONT_DESK", "Front desk"], ["REST", "Restaurant"], ["BAR", "Bar"]];

export default async function Shift({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("cash:shift"); const q = await searchParams;
  const open = await prisma.cashShift.findMany({ where: { status: "OPEN" } });
  const totals = await Promise.all(open.map((s) => fo.shiftTotals(prisma, s.id)));
  const recent = await prisma.cashShift.findMany({ where: { status: "CLOSED" }, orderBy: { closedAt: "desc" }, take: 10 });
  return (
    <Shell user={u} title="Cash desk and daily cash check" err={q.err} ok={q.ok}>
      {DESKS.map(([desk, label]) => { const t = totals.find((x) => x.shift.desk === desk); return (
        <section key={desk} className="card mb-4">
          <h2 className="mb-2 text-lg font-semibold">{label}</h2>
          {!t ? (
            <form action={openShiftAction} className="flex flex-wrap items-end gap-3"><input type="hidden" name="desk" value={desk} /><Field label="Cash in the drawer now ₹"><input name="float" inputMode="decimal" defaultValue="0" className="inp" /></Field><button className="btn">Open shift</button></form>
          ) : (<>
            <p className="text-sm text-slate-600">Opened by {t.shift.userName} at {when(t.shift.openedAt)} · {t.count} payments · Opening {inr(t.shift.openingFloat)} · cash in {inr(t.cashIn)} · cash out {inr(t.cashOut)}</p>
            <p className="my-1 text-sm">Other: {Object.entries(t.byMethod).filter(([m]) => m !== "CASH").map(([m, v]) => `${m} ${inr(v)}`).join(" · ") || "none"}</p>
            <p className="text-sm text-slate-500">The expected cash is hidden until you count (so the count is honest).</p>
            <form action={closeShiftAction} className="mt-3 grid gap-3 sm:grid-cols-4"><input type="hidden" name="id" value={t.shift.id} /><Field label="Cash counted ₹"><input name="counted" required inputMode="decimal" className="inp" /></Field><div className="sm:col-span-2"><Field label="If it does not match, why?"><input name="reason" className="inp" /></Field></div><div className="flex items-end"><button className="btn w-full">Close shift</button></div></form>
          </>)}
        </section>); })}
      <h2 className="mb-2 mt-6 font-semibold">Recently closed</h2>
      <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Desk</th><th className="th">By</th><th className="th">Closed</th><th className="th text-right">Expected</th><th className="th text-right">Counted</th><th className="th text-right">Difference</th></tr></thead><tbody>
        {recent.map((s) => <tr key={s.id}><td className="td">{s.desk}</td><td className="td">{s.userName}</td><td className="td">{when(s.closedAt)}</td><td className="td text-right">{inr(s.expectedCash)}</td><td className="td text-right">{inr(s.countedCash)}</td><td className={`td text-right ${Number(s.variance) !== 0 ? "font-bold text-red-700" : ""}`}>{inr(s.variance)}</td></tr>)}
      </tbody></table></div>
    </Shell>
  );
}
