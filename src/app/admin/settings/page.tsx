import { prisma } from "@/core/db";
import { SETTINGS, getAllSettings } from "@/core/settings";
import { pageUser } from "@/lib/session";
import { Shell } from "@/lib/shell";
import { saveSettingAction } from "../../actions";

export default async function Settings({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("admin:settings:manage"); const { err, ok } = await searchParams;
  const vals = await getAllSettings();
  const history = await prisma.settingHistory.findMany({ orderBy: { id: "desc" }, take: 15 });
  const groups = [...new Set(Object.values(SETTINGS).map((s) => s.group))];
  const show = (v: unknown, kind: string) => (v === null || v === undefined ? "" : kind === "json" ? JSON.stringify(v) : String(v));
  return (
    <Shell user={u} title="Hotel settings" err={err} ok={ok}>
      <p className="mb-4 text-sm text-slate-500">Empty means &quot;not set yet&quot;. Nothing is assumed. Every change is logged with the old value.</p>
      {groups.map((g) => (
        <section key={g} className="card mb-4">
          <h2 className="mb-3 font-semibold">{g}</h2>
          <div className="space-y-3">
            {Object.entries(SETTINGS).filter(([, s]) => s.group === g).map(([key, s]) => (
              <form key={key} action={saveSettingAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="key" value={key} />
                <label className="min-w-64 flex-1 text-sm"><span className="mb-1 block font-medium">{s.label}</span>
                  {s.kind === "json" ? <textarea name="value" defaultValue={show(vals[key], s.kind)} rows={2} className="inp py-2 font-mono text-sm" />
                    : <input name="value" defaultValue={show(vals[key], s.kind)} type={s.kind === "time" ? "time" : s.kind === "number" ? "number" : "text"} step="any" className="inp" />}</label>
                <button className="btn-sec">Save</button>
              </form>
            ))}
          </div>
        </section>
      ))}
      <h2 className="mb-2 mt-6 font-semibold">Recent changes</h2>
      <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">When</th><th className="th">Setting</th><th className="th">Old</th><th className="th">New</th></tr></thead><tbody>
        {history.map((h) => <tr key={String(h.id)}><td className="td">{h.changedAt.toLocaleString("en-IN")}</td><td className="td">{h.key}</td><td className="td font-mono text-xs">{JSON.stringify(h.oldValue)}</td><td className="td font-mono text-xs">{JSON.stringify(h.newValue)}</td></tr>)}
        {history.length === 0 && <tr><td className="td text-slate-400" colSpan={4}>No changes yet.</td></tr>}
      </tbody></table></div>
    </Shell>
  );
}
