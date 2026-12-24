import Link from "next/link";
import { prisma } from "@/core/db";
import { can } from "@/core/rbac";
import { pendingFor } from "@/core/approvals";
import { translator } from "@/lib/i18n";
import { pageUser } from "@/lib/session";
import { Shell } from "@/lib/shell";

export default async function Home({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const u = await pageUser(); const { err } = await searchParams; const t = translator(u.locale);
  const pending = can(u, "approvals:view") ? (await pendingFor(u)).length : 0;
  const [rooms, items, staff] = await Promise.all([
    can(u, "rooms:view") ? prisma.room.count({ where: { active: true } }) : null,
    can(u, "items:view") ? prisma.item.count({ where: { active: true } }) : null,
    can(u, "staff:view") ? prisma.employee.count({ where: { status: "ACTIVE" } }) : null,
  ]);
  return (
    <Shell user={u} title={t("dashboard")} err={err}>
      <section className="mb-6">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">{t("attention")}</h2>
        {pending > 0 ? (
          <Link href="/approvals" className="card block border-amber-300 bg-amber-50 text-lg font-medium">{pending} {t("pending")} →</Link>
        ) : <div className="card text-slate-500">Nothing needs your attention.</div>}
      </section>
      <section className="grid gap-4 sm:grid-cols-3">
        {rooms !== null && <Link href="/rooms" className="card"><div className="text-3xl font-bold">{rooms}</div><div className="text-slate-500">Active rooms</div></Link>}
        {items !== null && <Link href="/items" className="card"><div className="text-3xl font-bold">{items}</div><div className="text-slate-500">Stock items</div></Link>}
        {staff !== null && <Link href="/staff" className="card"><div className="text-3xl font-bold">{staff}</div><div className="text-slate-500">Active staff</div></Link>}
      </section>
      <p className="mt-8 text-sm text-slate-400">Stage 1: foundation. Revenue, occupancy and cash figures arrive with the later stages.</p>
    </Shell>
  );
}
