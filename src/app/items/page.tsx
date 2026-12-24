import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { fmt } from "@/core/money";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { saveItemAction } from "../actions";

export default async function Items({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string; q?: string }> }) {
  const u = await pageUser("items:view"); const { err, ok, q } = await searchParams;
  const [cats, units, items] = await Promise.all([
    prisma.itemCategory.findMany({ orderBy: { code: "asc" } }), prisma.unit.findMany({ orderBy: { code: "asc" } }),
    prisma.item.findMany({ where: q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { code: { contains: q, mode: "insensitive" } }] } : {}, include: { category: true, unit: true }, orderBy: { code: "asc" }, take: 300 }),
  ]);
  return (
    <Shell user={u} title="Stock items" err={err} ok={ok}>
      <form className="mb-4 flex gap-2"><input name="q" defaultValue={q} placeholder="Search name or code" className="inp max-w-sm" /><button className="btn-sec">Search</button></form>
      <div className="card mb-6 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Code</th><th className="th">Name</th><th className="th">Category</th><th className="th">Unit</th><th className="th">Cost ₹</th><th className="th">Reorder at</th><th className="th">Status</th></tr></thead><tbody>
        {items.map((i) => <tr key={i.id}><td className="td">{i.code}</td><td className="td">{i.name}{i.isLiquor && " 🍾"}</td><td className="td">{i.category.name}</td><td className="td">{i.unit.code}</td><td className="td">{fmt(i.cost.toString())}</td><td className="td">{i.reorderLevel.toString()}</td><td className="td">{i.active ? "Active" : "Inactive"}</td></tr>)}
        {items.length === 0 && <tr><td className="td text-slate-400" colSpan={7}>No items yet. Add one below or import a CSV.</td></tr>}
      </tbody></table></div>
      {can(u, "items:manage") && (
        <form action={saveItemAction} className="card grid gap-3 sm:grid-cols-4">
          <Field label="Code"><input name="code" required className="inp" /></Field><Field label="Name"><input name="name" required className="inp" /></Field>
          <Field label="Category"><select name="categoryCode" className="inp">{cats.map((c) => <option key={c.id} value={c.code}>{c.name}</option>)}</select></Field>
          <Field label="Unit"><select name="unitCode" className="inp">{units.map((x) => <option key={x.id} value={x.code}>{x.code}</option>)}</select></Field>
          <Field label="Cost ₹"><input name="cost" inputMode="decimal" className="inp" /></Field><Field label="Reorder level"><input name="reorderLevel" inputMode="decimal" className="inp" /></Field>
          <Field label="Liquor?"><select name="isLiquor" className="inp"><option value="no">No</option><option value="yes">Yes</option></select></Field>
          <Field label="Status"><select name="active" className="inp"><option value="yes">Active</option><option value="no">Inactive</option></select></Field>
          <div className="sm:col-span-4"><button className="btn">Save item</button> <span className="ml-2 text-xs text-slate-400">Existing code = update. Items are never deleted, only made inactive. Liquor is tracked in ml, other drinks in pieces (set by Unit).</span></div>
        </form>
      )}
    </Shell>
  );
}
