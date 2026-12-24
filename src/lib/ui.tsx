import { Field } from "./shell";

export const inr = (v: { toString(): string } | number | null | undefined) => "₹" + Number((v ?? 0).toString()).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const day = (x: Date | string | null | undefined) => (x ? new Date(x).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" }) : "");
export const when = (x: Date | string | null | undefined) => (x ? new Date(x).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "");

const TONES: Record<string, string> = { green: "bg-emerald-50 text-emerald-700 ring-emerald-600/20", red: "bg-red-50 text-red-700 ring-red-600/20", amber: "bg-amber-50 text-amber-800 ring-amber-600/20", blue: "bg-blue-50 text-blue-700 ring-blue-600/20", slate: "bg-slate-100 text-slate-700 ring-slate-500/20" };
export const Badge = ({ tone = "slate", children }: { tone?: keyof typeof TONES; children: React.ReactNode }) => <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${TONES[tone]}`}>{children}</span>;

// Payment boxes: UPI, card and bank need the reference from the slip or the app.
export function PayFields({ prefix = "", label = "Payment" }: { prefix?: string; label?: string }) {
  return (
    <div className="grid gap-2 sm:grid-cols-3">
      <Field label={`${label}: how`}><select name={prefix + "method"} className="inp"><option value="CASH">Cash</option><option value="UPI">UPI</option><option value="CARD">Card</option><option value="BANK">Bank transfer</option></select></Field>
      <Field label="Amount ₹"><input name={prefix + "amount"} inputMode="decimal" className="inp" /></Field>
      <Field label="Slip / UPI reference"><input name={prefix + "reference"} className="inp" placeholder="not needed for cash" /></Field>
    </div>
  );
}
export const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (<section className="mb-8"><h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-slate-500"><span className="h-4 w-1 rounded bg-amber-400" />{title}</h2>{children}</section>);

export function Tabs({ base, tabs, current }: { base: string; tabs: [string, string][]; current: string }) {
  return (
    <nav className="mb-5 flex gap-1 overflow-x-auto rounded-xl bg-slate-200/60 p-1" aria-label="Sections">
      {tabs.map(([k, label]) => <a key={k} href={`${base}?tab=${k}`} aria-current={current === k ? "page" : undefined} className={`whitespace-nowrap rounded-lg px-4 py-2.5 text-sm font-medium transition ${current === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>{label}</a>)}
    </nav>
  );
}
export const Empty = ({ children }: { children: React.ReactNode }) => <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 p-8 text-center text-slate-500">{children}</div>;
