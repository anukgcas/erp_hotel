import Link from "next/link";
import { prisma } from "@/core/db";
import { IMPORT_KINDS } from "@/modules/import";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { importAction } from "../actions";

export default async function Import({ searchParams }: { searchParams: Promise<{ err?: string; batch?: string }> }) {
  const u = await pageUser("import:run"); const { err, batch } = await searchParams;
  const b = batch ? await prisma.importBatch.findUnique({ where: { id: batch }, include: { errors: { orderBy: { rowNo: "asc" }, take: 200 } } }) : null;
  const recent = await prisma.importBatch.findMany({ orderBy: { createdAt: "desc" }, take: 10 });
  return (
    <Shell user={u} title="Import old records (CSV)" err={err}>
      {b && (
        <div className={`card mb-6 ${b.errorRows ? "border-red-300" : "border-green-300"}`}>
          <div className="font-semibold">{IMPORT_KINDS[b.kind]?.label}: {b.status === "COMMITTED" ? "Imported" : b.status === "DRY_RUN" ? (b.errorRows ? "Check failed" : "Check passed (nothing saved yet)") : "Nothing imported"}</div>
          <div className="text-sm text-slate-600">{b.totalRows} row(s) read · {b.errorRows} problem(s){b.errorRows > 0 && " · no data was changed, fix the file and try again"}</div>
          {b.errors.length > 0 && <ul className="mt-2 max-h-64 list-disc overflow-auto pl-5 text-sm text-red-800">{b.errors.map((e) => <li key={e.id}>{e.rowNo > 0 ? `Row ${e.rowNo}: ` : ""}{e.message}</li>)}</ul>}
        </div>
      )}
      <form action={importAction} encType="multipart/form-data" className="card mb-6 grid gap-3 sm:grid-cols-3">
        <Field label="What are you importing?"><select name="kind" className="inp">{Object.entries(IMPORT_KINDS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}</select></Field>
        <Field label="CSV file"><input type="file" name="file" accept=".csv,text/csv" required className="inp py-2" /></Field>
        <Field label="Mode"><select name="mode" className="inp"><option value="check">1. Check only (saves nothing)</option><option value="commit">2. Check and save</option></select></Field>
        <div className="sm:col-span-3"><button className="btn">Run</button></div>
        <p className="text-xs text-slate-500 sm:col-span-3">The whole file is checked first. If any row has a problem, nothing is saved. Re-importing the same code or number updates the record, it never duplicates. Import in this order: departments, units, item categories, room types, then rooms, items, staff.</p>
      </form>
      <h2 className="mb-2 font-semibold">Column templates</h2>
      <div className="mb-6 flex flex-wrap gap-2">{Object.entries(IMPORT_KINDS).map(([k, s]) => <Link key={k} href={`/import/template/${k}`} className="btn-sec">{s.label}</Link>)}</div>
      <h2 className="mb-2 font-semibold">Recent imports</h2>
      <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">When</th><th className="th">Type</th><th className="th">File</th><th className="th">Status</th><th className="th">Rows</th><th className="th">Problems</th></tr></thead><tbody>
        {recent.map((r) => <tr key={r.id}><td className="td">{r.createdAt.toLocaleString("en-IN")}</td><td className="td">{r.kind}</td><td className="td">{r.filename}</td><td className="td">{r.status}</td><td className="td">{r.totalRows}</td><td className="td">{r.errorRows}</td></tr>)}
        {recent.length === 0 && <tr><td className="td text-slate-400" colSpan={6}>None yet.</td></tr>}
      </tbody></table></div>
    </Shell>
  );
}
