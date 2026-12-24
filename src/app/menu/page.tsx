import { prisma } from "@/core/db";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { inr } from "@/lib/ui";
import * as rest from "@/modules/restaurant";
import { saveMenuItemAction, saveTableAction } from "../actions2";

export const dynamic = "force-dynamic";

export default async function Menu({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("rest:manage"); const q = await searchParams;
  const [menu, tables, stockItems] = await Promise.all([prisma.menuItem.findMany({ orderBy: [{ outlet: "asc" }, { category: "asc" }, { name: "asc" }] }), prisma.diningTable.findMany({ where: { active: true }, orderBy: [{ outlet: "asc" }, { name: "asc" }] }), prisma.item.findMany({ where: { isLiquor: true }, orderBy: { name: "asc" } })]);
  const h = await headers(); const base = process.env.PUBLIC_URL ?? `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
  const qrs = await Promise.all(tables.map(async (t) => { const k = await rest.ensureQr("TABLE", t.id); const url = `${base}/q/${k.token}`; return { t, url, svg: await QRCode.toString(url, { type: "svg", margin: 1, width: 150 }) }; }));
  return (
    <Shell user={u} title="Menu, tables and QR codes" err={q.err} ok={q.ok}>
      <form action={saveMenuItemAction} className="card mb-6 grid gap-3 sm:grid-cols-4">
        <h2 className="font-semibold sm:col-span-4">Add or change a menu item (same name = change)</h2>
        <Field label="Where"><select name="outlet" className="inp"><option value="REST">Restaurant</option><option value="BAR">Bar</option></select></Field>
        <Field label="Section"><input name="category" required className="inp" placeholder="Starters" /></Field>
        <Field label="Name"><input name="name" required className="inp" /></Field>
        <Field label="Price ₹"><input name="price" required inputMode="decimal" className="inp" /></Field>
        <Field label="Tax group"><select name="taxKind" className="inp"><option value="food">Food</option><option value="bar">Bar</option></select></Field>
        <Field label="Liquor?"><select name="isLiquor" className="inp"><option value="no">No</option><option value="yes">Yes</option></select></Field>
        <Field label="Stock item (bar)"><select name="stockItemId" className="inp"><option value="">None</option>{stockItems.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></Field>
        <Field label="ml per serve"><input name="pourMl" inputMode="decimal" className="inp" placeholder="60" /></Field>
        <div className="sm:col-span-4"><button className="btn">Save item</button></div>
      </form>
      <div className="card mb-6 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Where</th><th className="th">Section</th><th className="th">Item</th><th className="th text-right">Price</th></tr></thead><tbody>{menu.map((m) => <tr key={m.id}><td className="td">{m.outlet}</td><td className="td">{m.category}</td><td className="td">{m.name}{m.isLiquor ? " 🍷" : ""}</td><td className="td text-right">{inr(m.price)}</td></tr>)}</tbody></table></div>
      <form action={saveTableAction} className="card mb-6 grid gap-3 sm:grid-cols-6">
        <h2 className="font-semibold sm:col-span-6">Add or change a table</h2>
        <Field label="Where"><select name="outlet" className="inp"><option value="REST">Restaurant</option><option value="BAR">Bar</option></select></Field>
        <Field label="Name"><input name="name" required className="inp" /></Field><Field label="Seats"><input name="seats" defaultValue="4" className="inp" /></Field><Field label="Column"><input name="posX" defaultValue="0" className="inp" /></Field><Field label="Row"><input name="posY" defaultValue="0" className="inp" /></Field>
        <div className="flex items-end"><button className="btn w-full">Save table</button></div>
      </form>
      <h2 className="mb-2 font-semibold">QR codes: print and stick on the tables</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">{qrs.map(({ t, url, svg }) => <div key={t.id} className="card text-center"><div dangerouslySetInnerHTML={{ __html: svg }} /><b>{t.outlet === "BAR" ? "Bar" : "Restaurant"} {t.name}</b><div className="break-all text-[10px] text-slate-400">{url}</div></div>)}</div>
    </Shell>
  );
}
