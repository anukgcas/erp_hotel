import { Field } from "./shell";

export const inr = (v: { toString(): string } | number | null | undefined) => "₹" + Number((v ?? 0).toString()).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const day = (x: Date | string | null | undefined) => (x ? new Date(x).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" }) : "");
export const when = (x: Date | string | null | undefined) => (x ? new Date(x).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "");

const TONES: Record<string, string> = { green: "bg-green-100 text-green-800", red: "bg-red-100 text-red-800", amber: "bg-amber-100 text-amber-900", blue: "bg-blue-100 text-blue-800", slate: "bg-slate-100 text-slate-700" };
export const Badge = ({ tone = "slate", children }: { tone?: keyof typeof TONES; children: React.ReactNode }) => <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONES[tone]}`}>{children}</span>;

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
export const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (<section className="mb-6"><h2 className="mb-2 font-semibold">{title}</h2>{children}</section>);

export function Tabs({ base, tabs, current }: { base: string; tabs: [string, string][]; current: string }) {
  return (
    <nav className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-200">
      {tabs.map(([k, label]) => <a key={k} href={`${base}?tab=${k}`} className={`whitespace-nowrap px-4 py-3 text-sm font-medium ${current === k ? "border-b-2 border-slate-900 text-slate-900" : "text-slate-500 hover:text-slate-900"}`}>{label}</a>)}
    </nav>
  );
}
export const Empty = ({ children }: { children: React.ReactNode }) => <div className="card text-slate-500">{children}</div>;
