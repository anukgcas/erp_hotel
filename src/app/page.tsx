import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pendingFor } from "@/core/approvals";
import { translator } from "@/lib/i18n";
import { pageUser } from "@/lib/session";
import { Badge, inr, when } from "@/lib/ui";
import { Shell } from "@/lib/shell";
import { dashboard, messaging } from "@/modules";

export const dynamic = "force-dynamic";
const Tile = ({ label, value, sub, href }: { label: string; value: React.ReactNode; sub?: React.ReactNode; href?: string }) => {
  const c = <><div className="text-sm text-slate-500">{label}</div><div className="text-2xl font-bold">{value}</div>{sub && <div className="text-xs text-slate-500">{sub}</div>}</>;
  return href ? <Link href={href} className="card block">{c}</Link> : <div className="card">{c}</div>;
};

export default async function Home({ searchParams }: { searchParams: Promise<{ err?: string; date?: string }> }) {
  const u = await pageUser(); const { err, date } = await searchParams; const t = translator(u.locale);
  const [unread, unack] = await Promise.all([can(u, "msg:use") ? messaging.unreadTotal(u.id) : 0, can(u, "msg:use") ? messaging.unacknowledgedCount(u) : 0]);
  const notices = (unread > 0 || unack > 0) && (
    <div className="mb-4 flex flex-wrap gap-2">{unack > 0 && <Link href="/messages/announcements" className="card border-amber-300 bg-amber-50">{unack} announcement(s) to read →</Link>}{unread > 0 && <Link href="/messages" className="card">{unread} unread message(s) →</Link>}</div>);

  if (!can(u, "dash:view")) {
    const pending = can(u, "approvals:view") ? (await pendingFor(u)).length : 0;
    const alerts = can(u, "alerts:view") ? await prisma.alert.findMany({ where: { status: { not: "ACCEPTED" } }, orderBy: [{ severity: "asc" }, { createdAt: "desc" }], take: 6 }) : [];
    const myTasks = can(u, "tasks:do") ? await prisma.task.count({ where: { assigneeId: u.id, status: "OPEN" } }) : 0;
    return (
      <Shell user={u} title={t("dashboard")} err={err}>
        {notices}
        <section className="mb-6"><h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">{t("attention")}</h2>
          {alerts.map((a) => <Link key={a.id} href="/alerts" className={`card mb-2 flex flex-wrap items-center gap-2 ${a.severity === "HIGH" ? "border-red-400 bg-red-50" : "border-amber-300 bg-amber-50"}`}><Badge tone={a.severity === "HIGH" ? "red" : "amber"}>{a.severity}</Badge><b>{a.title}</b><span className="text-xs text-slate-500">{when(a.createdAt)}</span></Link>)}
          {pending > 0 && <Link href="/approvals" className="card block border-amber-300 bg-amber-50 text-lg font-medium">{pending} {t("pending")} →</Link>}
          {myTasks > 0 && <Link href="/tasks" className="card mt-2 block text-lg font-medium">{myTasks} task(s) waiting for you →</Link>}
          {alerts.length === 0 && pending === 0 && myTasks === 0 && <div className="card text-slate-500">Nothing needs your attention.</div>}
        </section>
      </Shell>
    );
  }

  const x = await dashboard.dashboard(u, date);
  const a = x.attention;
  const problems: [number, string, string][] = [
    [a.approvals, "approvals waiting", "/approvals"], [a.invoiceMismatches, "vendor invoices do not match the order", "/purchase?tab=invoices"], [a.unmatchedBankLines, "bank lines not matched", "/accounts?tab=bank"],
    [a.overdueTasks, "tasks overdue", "/tasks"], [a.tasksToCheck, "finished tasks waiting to be checked", "/tasks"], [a.escalatedFaults, "faults escalated", "/maintenance/equipment"], [a.overdueRent, "rents overdue", "/rentals"],
    [a.outagesToReview, "internet outages to review", "/reconcile"], [a.handoversWaiting, "shift handovers not acknowledged", "/tasks"], [a.openCases, "complaints and incidents open", "/cases"], [a.documentsExpiring, "documents expiring or expired", "/documents"],
  ];
  return (
    <Shell user={u} title={`${t("dashboard")} · ${x.date}`} err={err}>
      {notices}
      <section className="mb-6"><h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">{t("attention")}</h2>
        {x.alerts.map((al) => <Link key={al.id} href="/alerts" className={`card mb-2 flex flex-wrap items-center gap-2 ${al.severity === "HIGH" ? "border-red-400 bg-red-50" : "border-amber-300 bg-amber-50"}`}><Badge tone={al.severity === "HIGH" ? "red" : "amber"}>{al.severity}</Badge><b>{al.title}</b><span className="text-xs text-slate-500">{when(al.createdAt)}</span></Link>)}
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{problems.filter(([n]) => n > 0).map(([n, text, href]) => <Link key={text} href={href} className="card border-amber-300 bg-amber-50"><b className="text-xl">{n}</b> {text} →</Link>)}</div>
        {x.alerts.length === 0 && problems.every(([n]) => n === 0) && <div className="card text-slate-500">Nothing needs your attention.</div>}
      </section>
      <section className="mb-6"><h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Revenue today (before tax)</h2>
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-5"><Tile label="Total" value={inr(x.revenue.total)} /><Tile label="Rooms" value={inr(x.revenue.rooms)} href="/frontoffice" /><Tile label="Restaurant" value={inr(x.revenue.restaurant)} href="/restaurant" /><Tile label="Bar" value={inr(x.revenue.bar)} href="/bar" /><Tile label="Rent received" value={inr(x.revenue.rent)} href="/rentals" /></div></section>
      <section className="mb-6"><h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Rooms</h2>
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4"><Tile label="Occupancy" value={`${x.rooms.occupancyPct.toFixed(1)}%`} sub={`${x.rooms.sold} of ${x.rooms.total} rooms`} /><Tile label="Average room rate" value={inr(x.rooms.arr)} /><Tile label="Revenue per available room" value={inr(x.rooms.revPar)} /><Tile label="Arrivals / departures" value={`${x.rooms.arrivals} / ${x.rooms.departures}`} /></div></section>
      {can(u, "acc:view") && <section className="mb-6"><h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Money</h2>
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4"><Tile label="Expenses today" value={inr(x.money.expensesToday)} href="/accounts?tab=expenses" /><Tile label="Cash in hand" value={inr(x.money.cashInHand)} href="/accounts" /><Tile label="Bank balances" value={inr(x.money.bank.total)} sub={`Bank ${inr(x.money.bank.bank)} · UPI ${inr(x.money.bank.upi)} · Card ${inr(x.money.bank.card)}`} /><Tile label="Profit this month" value={inr(x.money.monthProfit)} sub={`Income ${inr(x.money.monthIncome)}`} href="/accounts" /></div>
        <div className="mt-3 grid gap-3 grid-cols-2"><Tile label="Owed to you" value={inr(x.dues.owedToYou)} sub={`Guests ${inr(x.dues.detail.guests)} · Companies ${inr(x.dues.detail.corporate)} · Rent ${inr(x.dues.detail.rent)}`} /><Tile label="Owed by you" value={inr(x.dues.owedByYou)} sub="To vendors" href="/purchase?tab=payments" /></div></section>}
      <section><h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Operations</h2>
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4"><Tile label="Stock value" value={inr(x.operations.stockValue)} href="/purchase?tab=stock" /><Tile label="Staff in now" value={`${x.operations.staffIn} of ${x.operations.staffActive}`} href="/staff/attendance?tab=now" /><Tile label="Present today" value={x.operations.present} href="/staff/attendance" /><Tile label="Absent or missed punch" value={x.operations.absent} href="/staff/attendance" /></div></section>
    </Shell>
  );
}
