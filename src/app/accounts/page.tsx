import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { Badge, Empty, Tabs, day, inr } from "@/lib/ui";
import { todayStr } from "@/core/dates";
import * as ac from "@/modules/accounts";
import { postNowAction, recordExpenseAction, journalAction, reverseVoucherAction, importBankAction, matchLineAction, explainLineAction, pettyCashAction, createLoanAction, payInstalmentAction, setBudgetAction, corpReceiptAction, otaPayoutAction } from "../actions3";

export const dynamic = "force-dynamic";
type Q = { tab?: string; from?: string; to?: string; date?: string; acc?: string; month?: string; err?: string; ok?: string };

export default async function Accounts({ searchParams }: { searchParams: Promise<Q> }) {
  const u = await pageUser("acc:view"); const q = await searchParams; const tab = q.tab ?? "reports";
  const tabs: [string, string][] = [["reports", "Reports"], ["daybook", "Day book"], ["ledger", "Ledger"], ["expenses", "Expenses"], ["bank", "Bank match"], ["tax", "Tax"], ["journal", "Journal"], ["more", "Loans, budgets, receivables"]];
  const today = todayStr(); const from = q.from ?? today.slice(0, 8) + "01", to = q.to ?? today;
  return (
    <Shell user={u} title="Accounts and books" err={q.err} ok={q.ok}>
      <div className="mb-3 flex flex-wrap items-center gap-3"><form action={postNowAction}><button className="btn-sec">Post everything to the books now</button></form><span className="text-sm text-slate-500">This also happens by itself every minute.</span></div>
      <Tabs base="/accounts" tabs={tabs} current={tab} />
      {tab === "reports" && await Reports(from, to)}
      {tab === "daybook" && await DayBook(u, q.date ?? today)}
      {tab === "ledger" && await Ledger(q.acc, from, to)}
      {tab === "expenses" && await Expenses(u)}
      {tab === "bank" && await Bank(u)}
      {tab === "tax" && await Tax(from, to)}
      {tab === "journal" && await Journal(u)}
      {tab === "more" && await More(u, q.month ?? today.slice(0, 7))}
    </Shell>
  );
}
const Range = ({ tab, from, to }: { tab: string; from: string; to: string }) => (
  <form className="mb-4 flex flex-wrap items-end gap-2"><input type="hidden" name="tab" value={tab} /><Field label="From"><input type="date" name="from" defaultValue={from} className="inp" /></Field><Field label="To"><input type="date" name="to" defaultValue={to} className="inp" /></Field><button className="btn-sec">Show</button></form>
);
const T = ({ rows }: { rows: [string, string, boolean?][] }) => <table className="w-full"><tbody>{rows.map(([a, b, bold], i) => <tr key={i} className={bold ? "bg-slate-50 font-semibold" : ""}><td className="td">{a}</td><td className="td text-right">{b}</td></tr>)}</tbody></table>;

async function Reports(from: string, to: string) {
  const [pl, bs, cf, tb] = await Promise.all([ac.profitAndLoss(from, to), ac.balanceSheet(to), ac.cashFlow(from, to), ac.trialBalance(to)]);
  return (<>
    <Range tab="reports" from={from} to={to} />
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="card p-0"><h2 className="p-3 font-semibold">Profit and loss</h2><T rows={[...pl.income.map((r) => [r.account.name, inr(r.amount)] as [string, string]), ["Total income", inr(pl.totalIncome), true], ...pl.expenses.map((r) => [r.account.name, inr(r.amount)] as [string, string]), ["Total expenses", inr(pl.totalExpense), true], [pl.profit.gte(0) ? "Profit" : "Loss", inr(pl.profit), true]]} /></div>
      <div className="card p-0"><h2 className="p-3 font-semibold">Cash flow (cash, bank, UPI, card)</h2><T rows={[["Opening", inr(cf.opening)], ...Object.entries(cf.byKind).map(([k, v]) => [k.replace(/_/g, " ").toLowerCase(), `+${inr(v.inflow)}  −${inr(v.outflow)}`] as [string, string]), ["Money in", inr(cf.inflow)], ["Money out", inr(cf.outflow)], ["Closing", inr(cf.closing), true]]} /></div>
      <div className="card p-0"><h2 className="p-3 font-semibold">Balance sheet as on {to}</h2><T rows={[...bs.assets.map((r) => [r.account.name, inr(r.amount)] as [string, string]), ["Total assets", inr(bs.totalAssets), true], ...bs.liabilities.map((r) => [r.account.name, inr(r.amount)] as [string, string]), ["Total liabilities", inr(bs.totalLiabilities), true], ...bs.equity.map((r) => [r.account.name, inr(r.amount)] as [string, string]), ["Earnings so far", inr(bs.earnings)], ["Total equity", inr(bs.totalEquity), true]]} />{!bs.balanced && <p className="p-3 text-red-700">Does not balance. Tell the developer.</p>}</div>
      <div className="card overflow-x-auto p-0"><h2 className="p-3 font-semibold">Trial balance as on {to} {tb.balanced ? <Badge tone="green">balanced</Badge> : <Badge tone="red">NOT balanced</Badge>}</h2><table className="w-full"><thead><tr><th className="th">Account</th><th className="th text-right">Debit</th><th className="th text-right">Credit</th></tr></thead><tbody>{tb.rows.map((r) => <tr key={r.account.id}><td className="td">{r.account.code} {r.account.name}</td><td className="td text-right">{r.dr.isZero() ? "" : inr(r.dr)}</td><td className="td text-right">{r.cr.isZero() ? "" : inr(r.cr)}</td></tr>)}<tr className="bg-slate-50 font-semibold"><td className="td">Total</td><td className="td text-right">{inr(tb.totalDr)}</td><td className="td text-right">{inr(tb.totalCr)}</td></tr></tbody></table></div>
    </div></>);
}
async function DayBook(u: any, date: string) {
  const [vs, col] = await Promise.all([ac.daybook(date), ac.collectionsReport(date)]);
  return (<>
    <form className="mb-4 flex items-end gap-2"><input type="hidden" name="tab" value="daybook" /><Field label="Date"><input type="date" name="date" defaultValue={date} className="inp" /></Field><button className="btn-sec">Show</button></form>
    <div className="card mb-4"><h2 className="font-semibold">Collections on {day(date)}</h2>{Object.keys(col.by).length === 0 ? <p className="text-slate-500">No payments.</p> : <table className="w-full"><thead><tr><th className="th">Method</th><th className="th text-right">Guest bills</th><th className="th text-right">Restaurant / bar</th></tr></thead><tbody>{Object.entries(col.by).map(([m, v]) => <tr key={m}><td className="td">{m}</td><td className="td text-right">{inr(v.guest)}</td><td className="td text-right">{inr(v.outlet)}</td></tr>)}</tbody></table>}<p className="mt-2 text-sm text-slate-500">Bank lines not matched yet: {col.unmatchedStatementLines}</p></div>
    {vs.length === 0 ? <Empty>No entries on this day.</Empty> : vs.map((v) => (
      <div key={v.id} className="card mb-2"><div className="flex flex-wrap justify-between gap-2"><span><b>{v.number}</b> · {v.narration}{v.reversesId && <Badge tone="amber">correction</Badge>}</span>
        {can(u, "acc:post") && !v.reversesId && <form action={reverseVoucherAction} className="flex gap-1"><input type="hidden" name="id" value={v.id} /><input name="reason" required placeholder="Why correct it" className="inp !min-h-9 !w-44" /><button className="btn-sec !min-h-9">Reverse</button></form>}</div>
        <table className="mt-1 w-full text-sm"><tbody>{v.lines.map((l) => <tr key={l.id}><td className="py-0.5">{l.account.name}</td><td className="text-right">{Number(l.debit) ? inr(l.debit) : ""}</td><td className="text-right">{Number(l.credit) ? inr(l.credit) : ""}</td></tr>)}</tbody></table></div>))}</>);
}
async function Ledger(acc: string | undefined, from: string, to: string) {
  const accounts = await prisma.account.findMany({ orderBy: { code: "asc" } }); const led = acc ? await ac.ledger(acc, from, to) : null;
  return (<>
    <form className="mb-4 flex flex-wrap items-end gap-2"><input type="hidden" name="tab" value="ledger" /><Field label="Account"><select name="acc" defaultValue={acc} className="inp"><option value="">Choose…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></Field><Field label="From"><input type="date" name="from" defaultValue={from} className="inp" /></Field><Field label="To"><input type="date" name="to" defaultValue={to} className="inp" /></Field><button className="btn-sec">Show</button></form>
    {led && <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Date</th><th className="th">Voucher</th><th className="th text-right">Debit</th><th className="th text-right">Credit</th><th className="th text-right">Balance</th></tr></thead><tbody><tr className="bg-slate-50"><td className="td" colSpan={4}>Opening</td><td className="td text-right">{inr(led.opening)}</td></tr>{led.rows.map(({ line, balance }) => <tr key={line.id}><td className="td">{day(line.voucher.date)}</td><td className="td">{line.voucher.number} {line.voucher.narration}</td><td className="td text-right">{Number(line.debit) ? inr(line.debit) : ""}</td><td className="td text-right">{Number(line.credit) ? inr(line.credit) : ""}</td><td className="td text-right">{inr(balance)}</td></tr>)}<tr className="bg-slate-50 font-semibold"><td className="td" colSpan={4}>Closing</td><td className="td text-right">{inr(led.closing)}</td></tr></tbody></table></div>}</>);
}
async function Expenses(u: any) {
  const [exps, accs, depts] = await Promise.all([prisma.expense.findMany({ orderBy: { createdAt: "desc" }, take: 40 }), prisma.account.findMany({ where: { type: "EXPENSE" }, orderBy: { code: "asc" } }), prisma.department.findMany({ orderBy: { name: "asc" } })]);
  const an = new Map(accs.map((a) => [a.id, a.name]));
  return (<>
    {can(u, "acc:post") && <form action={recordExpenseAction} encType="multipart/form-data" className="card mb-6 grid gap-3 sm:grid-cols-4"><h2 className="font-semibold sm:col-span-4">Record an expense (a photo of the bill is required)</h2>
      <Field label="Date"><input type="date" name="date" defaultValue={todayStr()} className="inp" /></Field><Field label="Type of expense"><select name="accountId" className="inp">{accs.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field><Field label="Department"><select name="departmentId" className="inp"><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field><Field label="Paid to"><input name="payee" required className="inp" /></Field>
      <Field label="Amount ₹ (before tax)"><input name="amount" required inputMode="decimal" className="inp" /></Field><Field label="Tax ₹"><input name="taxAmount" inputMode="decimal" className="inp" /></Field><Field label="Paid from"><select name="paidFrom" className="inp"><option value="PETTY">Petty cash</option><option value="CASH">Cash</option><option value="BANK">Bank</option></select></Field><Field label="Bill photo"><input type="file" name="bill" accept="image/*" required className="inp" /></Field>
      <div className="sm:col-span-3"><Field label="What was it for"><input name="narration" required className="inp" /></Field></div><div className="flex items-end"><button className="btn w-full">Save expense</button></div></form>}
    <div className="card overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">No.</th><th className="th">Date</th><th className="th">Paid to</th><th className="th">Type</th><th className="th text-right">Amount</th><th className="th">Status</th><th className="th">Bill</th></tr></thead><tbody>{exps.map((e) => <tr key={e.id}><td className="td">{e.number}</td><td className="td">{day(e.date)}</td><td className="td">{e.payee}<br /><span className="text-xs text-slate-500">{e.narration}</span></td><td className="td">{an.get(e.accountId)}</td><td className="td text-right">{inr(Number(e.amount) + Number(e.taxAmount))}</td><td className="td"><Badge tone={e.status === "POSTED" ? "green" : e.status === "REJECTED" ? "red" : "amber"}>{e.status.replace("_", " ")}</Badge>{e.possibleDuplicateOfId && <div className="text-xs text-red-700">Possible duplicate</div>}</td><td className="td"><a className="underline" href={`/files/${e.attachmentId}`} target="_blank">view</a></td></tr>)}</tbody></table></div></>);
}
async function Bank(u: any) {
  const [accs, lines] = await Promise.all([prisma.account.findMany({ where: { type: "ASSET", sysKey: { in: ["BANK", "UPI", "CARD"] } } }), prisma.bankStatementLine.findMany({ where: { status: "UNMATCHED" }, orderBy: { date: "asc" }, take: 60 })]);
  return (<>
    {can(u, "acc:reconcile") && <form action={importBankAction} encType="multipart/form-data" className="card mb-6 grid gap-3 sm:grid-cols-3"><h2 className="font-semibold sm:col-span-3">Import a bank or gateway statement (CSV with date, description, amount, reference)</h2><Field label="Account"><select name="accountId" className="inp">{accs.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field><Field label="CSV file"><input type="file" name="file" accept=".csv" className="inp" /></Field><div className="flex items-end"><button className="btn w-full">Import and match</button></div></form>}
    <h2 className="mb-2 font-semibold">Not matched yet ({lines.length})</h2>
    {lines.length === 0 ? <Empty>Everything is matched or explained.</Empty> : lines.map((l) => <div key={l.id} className="card mb-2"><div className="flex flex-wrap justify-between gap-2"><span>{day(l.date)} · {l.description} {l.reference && `· ${l.reference}`}</span><b className={Number(l.amount) < 0 ? "text-red-700" : ""}>{inr(l.amount)}</b></div>
      {can(u, "acc:reconcile") && <div className="mt-2 grid gap-2 sm:grid-cols-2"><form action={matchLineAction} className="flex gap-1"><input type="hidden" name="id" value={l.id} /><input name="receipt" required placeholder="Receipt or payment number" className="inp" /><button className="btn-sec">Match</button></form><form action={explainLineAction} className="flex gap-1"><input type="hidden" name="id" value={l.id} /><input name="text" required placeholder="Explain (e.g. bank charge)" className="inp" /><button className="btn-sec">Explain</button></form></div>}</div>)}</>);
}
async function Tax(from: string, to: string) {
  const r = await ac.taxReport(from, to);
  return (<>
    <Range tab="tax" from={from} to={to} />
    {!r.ratesConfigured && <div className="card mb-4 border-amber-300 bg-amber-50">No tax rates are set yet (Settings → tax.rates). Until the owner or accountant enters them, tax shows as zero.</div>}
    <div className="mb-4 grid gap-3 sm:grid-cols-3"><div className="card"><div className="text-2xl font-bold">{inr(r.outputTax)}</div><div className="text-slate-500">Tax collected</div></div><div className="card"><div className="text-2xl font-bold">{inr(r.inputTax)}</div><div className="text-slate-500">Tax paid on purchases</div></div><div className="card"><div className="text-2xl font-bold">{inr(r.payable)}</div><div className="text-slate-500">Net payable</div></div></div>
    <div className="card mb-3 overflow-x-auto p-0"><table className="w-full"><thead><tr><th className="th">Category</th><th className="th text-right">Taxable value</th><th className="th text-right">Tax</th></tr></thead><tbody>{Object.entries(r.out).map(([k, v]) => <tr key={k}><td className="td">{k}</td><td className="td text-right">{inr(v.taxable)}</td><td className="td text-right">{inr(v.tax)}</td></tr>)}</tbody></table></div>
    <a className="btn-sec inline-block" href={`/accounts/export?from=${from}&to=${to}`}>Download as CSV</a></>);
}
async function Journal(u: any) {
  const accs = await prisma.account.findMany({ orderBy: { code: "asc" } });
  if (!can(u, "acc:post")) return <Empty>You can view the books but not post to them.</Empty>;
  return <form action={journalAction} className="card grid gap-3 sm:grid-cols-4"><h2 className="font-semibold sm:col-span-4">Manual journal entry (debits must equal credits)</h2><Field label="Date"><input type="date" name="date" defaultValue={todayStr()} className="inp" /></Field><div className="sm:col-span-3"><Field label="Narration"><input name="narration" required className="inp" /></Field></div>
    {[0, 1, 2, 3].map((i) => <div key={i} className="grid gap-2 sm:col-span-4 sm:grid-cols-4"><select name={`acc${i}`} className="inp"><option value="">Account…</option>{accs.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select><input name={`dr${i}`} placeholder="Debit ₹" inputMode="decimal" className="inp" /><input name={`cr${i}`} placeholder="Credit ₹" inputMode="decimal" className="inp" /></div>)}
    <div><button className="btn">Post entry</button></div></form>;
}
async function More(u: any, month: string) {
  const [recv, loans, bud, depts, chans, corps, accs] = await Promise.all([ac.receivables(), prisma.loan.findMany({ include: { instalments: { orderBy: { no: "asc" } } } }), ac.budgetVsActual(month), prisma.department.findMany({ orderBy: { name: "asc" } }), prisma.channel.findMany(), prisma.corporateAccount.findMany({ where: { active: true } }), prisma.account.findMany({ where: { type: "ASSET", sysKey: { in: ["BANK", "CASH"] } } })]);
  const M = ({ name }: { name: string }) => <select name={name} className="inp"><option>BANK</option><option>CASH</option><option>UPI</option></select>;
  void accs;
  return (<div className="grid gap-4 lg:grid-cols-2">
    <div className="card"><h2 className="mb-2 font-semibold">Corporate receivables</h2>{recv.map((r) => <div key={r.corporate.id} className="mb-2 border-b pb-2"><div className="flex justify-between"><span>{r.corporate.name} {r.overLimit && <Badge tone="red">over limit</Badge>} {r.remind && <Badge tone="amber">chase</Badge>}</span><b>{inr(r.owed)}</b></div><div className="text-xs text-slate-500">Oldest {r.ageDays} days</div></div>)}
      {can(u, "acc:post") && <form action={corpReceiptAction} className="mt-2 grid gap-2 sm:grid-cols-2"><select name="corporateId" className="inp">{corps.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><input name="amount" placeholder="Amount ₹" required className="inp" /><M name="method" /><input name="reference" placeholder="Reference" className="inp" /><button className="btn-sec sm:col-span-2">Record money received</button></form>}</div>
    <div className="card"><h2 className="mb-2 font-semibold">Online travel site payout</h2>{can(u, "acc:reconcile") ? <form action={otaPayoutAction} className="grid gap-2"><select name="channelId" className="inp">{chans.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><input name="reference" placeholder="Their payout reference" required className="inp" /><input type="date" name="receivedOn" defaultValue={todayStr()} className="inp" /><input name="commission" placeholder="Commission ₹ deducted" className="inp" /><textarea name="bookings" rows={3} placeholder={"One per line: booking reference, amount\nBK-1001 4500"} className="inp" /><button className="btn-sec">Record payout</button></form> : <p className="text-slate-500">No permission.</p>}</div>
    <div className="card"><h2 className="mb-2 font-semibold">Budget for {month}</h2><form className="mb-2 flex gap-2"><input type="hidden" name="tab" value="more" /><input name="month" defaultValue={month} className="inp !w-32" /><button className="btn-sec">Show</button></form>{bud.map((b) => <div key={b.department.id} className="flex justify-between border-b py-1"><span>{b.department.name}</span><span className={b.over ? "font-bold text-red-700" : ""}>{inr(b.spent)} of {b.budget ? inr(b.budget) : "no budget"}</span></div>)}
      {can(u, "acc:manage") && <form action={setBudgetAction} className="mt-2 grid grid-cols-3 gap-2"><select name="departmentId" className="inp">{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select><input type="hidden" name="month" value={month} /><input name="amount" placeholder="₹" className="inp" /><button className="btn-sec">Set</button></form>}</div>
    <div className="card"><h2 className="mb-2 font-semibold">Loans</h2>{loans.map((l) => { const next = l.instalments.find((i) => !i.paidAt); return <div key={l.id} className="mb-2 border-b pb-2"><b>{l.name}</b> · {l.lender} · EMI {inr(l.emi)} · {l.instalments.filter((i) => i.paidAt).length}/{l.months} paid{next && <div className="flex items-center gap-2 text-sm">Next due {day(next.dueDate)} {can(u, "acc:manage") && <form action={payInstalmentAction} className="flex gap-1"><input type="hidden" name="id" value={next.id} /><select name="from" className="inp !min-h-9"><option>BANK</option><option>CASH</option></select><button className="btn-sec !min-h-9">Pay</button></form>}</div>}</div>; })}
      {can(u, "acc:manage") && <form action={createLoanAction} className="mt-2 grid gap-2 sm:grid-cols-2"><input name="name" placeholder="Loan name" required className="inp" /><input name="lender" placeholder="Lender" required className="inp" /><input name="principal" placeholder="Amount ₹" required className="inp" /><input name="rate" placeholder="Yearly interest %" required className="inp" /><input name="months" placeholder="Months" required className="inp" /><input type="date" name="startDate" defaultValue={todayStr()} className="inp" /><select name="into" className="inp"><option>BANK</option><option>CASH</option></select><button className="btn-sec">Record loan</button></form>}</div>
    <div className="card"><h2 className="mb-2 font-semibold">Petty cash top-up</h2>{can(u, "acc:manage") ? <form action={pettyCashAction} className="grid gap-2"><input name="amount" placeholder="Amount ₹" required className="inp" /><input name="reason" placeholder="Reason" required className="inp" /><button className="btn-sec">Ask for approval</button></form> : <p className="text-slate-500">No permission.</p>}</div>
  </div>);
}
