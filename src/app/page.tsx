import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pendingFor } from "@/core/approvals";
import { translator } from "@/lib/i18n";
import { pageUser } from "@/lib/session";
import { Badge, when } from "@/lib/ui";
import { Shell } from "@/lib/shell";

export default async function Home({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const u = await pageUser(); const { err } = await searchParams; const t = translator(u.locale);
  const pending = can(u, "approvals:view") ? (await pendingFor(u)).length : 0;
  const alerts = can(u, "alerts:view") ? await prisma.alert.findMany({ where: { status: { not: "ACCEPTED" } }, orderBy: [{ severity: "asc" }, { createdAt: "desc" }], take: 6 }) : [];
  const [rooms, items, staff] = await Promise.all([
    can(u, "rooms:view") ? prisma.room.count({ where: { active: true } }) : null,
    can(u, "items:view") ? prisma.item.count({ where: { active: true } }) : null,
    can(u, "staff:view") ? prisma.employee.count({ where: { status: "ACTIVE" } }) : null,
  ]);
  return (
    <Shell user={u} title={t("dashboard")} err={err}>
      <section className="mb-6">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">{t("attention")}</h2>
        {alerts.length > 0 && <div className="mb-3">{alerts.map((a) => <Link key={a.id} href="/alerts" className={`card mb-2 flex flex-wrap items-center gap-2 ${a.severity === "HIGH" ? "border-red-400 bg-red-50" : "border-amber-300 bg-amber-50"}`}><Badge tone={a.severity === "HIGH" ? "red" : "amber"}>{a.severity}</Badge><b>{a.title}</b><span className="text-xs text-slate-500">{when(a.createdAt)}</span></Link>)}</div>}
        {pending > 0 ? (
          <Link href="/approvals" className="card block border-amber-300 bg-amber-50 text-lg font-medium">{pending} {t("pending")} →</Link>
        ) : alerts.length === 0 ? <div className="card text-slate-500">Nothing needs your attention.</div> : null}
      </section>
      <section className="grid gap-4 sm:grid-cols-3">
        {rooms !== null && <Link href="/rooms" className="card"><div className="text-3xl font-bold">{rooms}</div><div className="text-slate-500">Active rooms</div></Link>}
        {items !== null && <Link href="/items" className="card"><div className="text-3xl font-bold">{items}</div><div className="text-slate-500">Stock items</div></Link>}
        {staff !== null && <Link href="/staff" className="card"><div className="text-3xl font-bold">{staff}</div><div className="text-slate-500">Active staff</div></Link>}
      </section>
          </Shell>
  );
}
