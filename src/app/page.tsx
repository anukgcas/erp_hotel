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
const Tile = ({ label, value, sub, href, tone = "slate" }: { label: string; value: React.ReactNode; sub?: React.ReactNode; href?: string; tone?: "slate" | "green" | "amber" | "blue" }) => {
  const bar = { slate: "bg-slate-300", green: "bg-emerald-400", amber: "bg-amber-400", blue: "bg-indigo-400" }[tone];
  const c = <><span className={`absolute left-0 top-4 h-8 w-1 rounded-r ${bar}`} /><div className="eyebrow">{label}</div><div className="mt-1 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">{value}</div>{sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}</>;
  return href ? <Link href={href} className="card relative block">{c}</Link> : <div className="card relative">{c}</div>;
};

const RANK: Record<string, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };
function AlertList({ alerts }: { alerts: { id: string; severity: string; title: string; createdAt: Date }[] }) {
  if (alerts.length === 0) return null;
  const sorted = [...alerts].sort((a, b) => RANK[a.severity] - RANK[b.severity]); const shown = sorted.slice(0, 5);
  return (
    <div className="card mb-3 divide-y divide-slate-100 !p-0">
      {shown.map((a) => <Link key={a.id} href="/alerts" className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-slate-50"><Badge tone={a.severity === "HIGH" ? "red" : a.severity === "MEDIUM" ? "amber" : "slate"}>{a.severity}</Badge><span className="min-w-0 flex-1 font-medium">{a.title}</span><span className="text-xs text-slate-500">{when(a.createdAt)}</span></Link>)}
      {alerts.length > shown.length && <Link href="/alerts" className="block px-4 py-3 text-center text-sm font-semibold text-indigo-700 hover:bg-slate-50">See all {alerts.length} alerts →</Link>}
    </div>
  );
}

export default async function Home({ searchParams }: { searchParams: Promise<{ err?: string; date?: string }> }) {
  const u = await pageUser(); const { err, date } = await searchParams; const t = translator(u.locale);
  const [unread, unack] = await Promise.all([can(u, "msg:use") ? messaging.unreadTotal(u.id) : 0, can(u, "msg:use") ? messaging.unacknowledgedCount(u) : 0]);
  const notices = (unread > 0 || unack > 0) && (
    <div className="mb-4 flex flex-wrap gap-2">{unack > 0 && <Link href="/messages/announcements" className="card border-amber-300 bg-amber-50">{unack} announcement(s) to read →</Link>}{unread > 0 && <Link href="/messages" className="card">{unread} unread message(s) →</Link>}</div>);

  if (!can(u, "dash:view")) {
    const pending = can(u, "approvals:view") ? (await pendingFor(u)).length : 0;
    const alerts = can(u, "alerts:view") ? await prisma.alert.findMany({ where: { status: { not: "ACCEPTED" } }, orderBy: [{ severity: "asc" }, { createdAt: "desc" }], take: 30 }) : [];
    const myTasks = can(u, "tasks:do") ? await prisma.task.count({ where: { assigneeId: u.id, status: "OPEN" } }) : 0;
    return (
      <Shell user={u} title={t("dashboard")} err={err}>
        {notices}
        <section className="mb-6"><h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-slate-500">{t("attention")}</h2>
          <AlertList alerts={alerts} />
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
    <Shell user={u} title={t("dashboard")} err={err}>
      {notices}
      <section className="mb-6"><h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-slate-500">{t("attention")}</h2>
        <AlertList alerts={x.alerts} />
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{problems.filter(([n]) => n > 0).map(([n, text, href]) => <Link key={text} href={href} className="card border-amber-300 bg-amber-50"><b className="text-xl">{n}</b> {text} →</Link>)}</div>
        {x.alerts.length === 0 && problems.every(([n]) => n === 0) && <div className="card text-slate-500">Nothing needs your attention.</div>}
      </section>
      <section className="mb-6"><h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-slate-500">Revenue today (before tax)</h2>
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-5"><Tile label="Total" value={inr(x.revenue.total)} tone="green" /><Tile label="Rooms" value={inr(x.revenue.rooms)} href="/frontoffice" /><Tile label="Restaurant" value={inr(x.revenue.restaurant)} href="/restaurant" /><Tile label="Bar" value={inr(x.revenue.bar)} href="/bar" /><Tile label="Rent received" value={inr(x.revenue.rent)} href="/rentals" /></div></section>
      <section className="mb-6"><h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-slate-500">Rooms</h2>
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4"><Tile tone="blue" label="Occupancy" value={`${x.rooms.occupancyPct.toFixed(1)}%`} sub={`${x.rooms.sold} of ${x.rooms.total} rooms`} /><Tile label="Average room rate" value={inr(x.rooms.arr)} /><Tile label="Revenue per available room" value={inr(x.rooms.revPar)} /><Tile label="Arrivals / departures" value={`${x.rooms.arrivals} / ${x.rooms.departures}`} /></div></section>
      {can(u, "acc:view") && <section className="mb-6"><h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-slate-500">Money</h2>
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4"><Tile label="Expenses today" value={inr(x.money.expensesToday)} href="/accounts?tab=expenses" /><Tile label="Cash in hand" value={inr(x.money.cashInHand)} href="/accounts" /><Tile label="Bank balances" value={inr(x.money.bank.total)} sub={`Bank ${inr(x.money.bank.bank)} · UPI ${inr(x.money.bank.upi)} · Card ${inr(x.money.bank.card)}`} /><Tile tone="green" label="Profit this month" value={inr(x.money.monthProfit)} sub={`Income ${inr(x.money.monthIncome)}`} href="/accounts" /></div>
        <div className="mt-3 grid gap-3 grid-cols-2"><Tile tone="amber" label="Owed to you" value={inr(x.dues.owedToYou)} sub={`Guests ${inr(x.dues.detail.guests)} · Companies ${inr(x.dues.detail.corporate)} · Rent ${inr(x.dues.detail.rent)}`} /><Tile tone="amber" label="Owed by you" value={inr(x.dues.owedByYou)} sub="To vendors" href="/purchase?tab=payments" /></div></section>}
      <section><h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-slate-500">Operations</h2>
        <div className="grid gap-3 grid-cols-2 lg:grid-cols-4"><Tile label="Stock value" value={inr(x.operations.stockValue)} href="/purchase?tab=stock" /><Tile label="Staff in now" value={`${x.operations.staffIn} of ${x.operations.staffActive}`} href="/staff/attendance?tab=now" /><Tile label="Present today" value={x.operations.present} href="/staff/attendance" /><Tile label="Absent or missed punch" value={x.operations.absent} href="/staff/attendance" /></div></section>
    </Shell>
  );
}
