import Link from "next/link";
import { can } from "@/core/rbac";
import type { SessionUser } from "@/core/auth";
import { translator } from "./i18n";
import { prisma } from "@/core/db";
import { getConnectivity } from "@/core/connectivity";
import { openAlertCount } from "@/core/alerts";
import { ConnBanner } from "./ConnBanner";
import { logoutAction, setLocaleAction } from "@/app/actions";

import { Sidebar, type NavGroup } from "./NavMenu";

type Item = { href: string; key: string; perm?: string };
const GROUPS: { key: string; icon: string; items: Item[] }[] = [
  { key: "g_overview", icon: "home", items: [{ href: "/", key: "dashboard" }, { href: "/alerts", key: "alerts", perm: "alerts:view" }, { href: "/approvals", key: "approvals", perm: "approvals:view" }, { href: "/reports", key: "reports", perm: "reports:view" }, { href: "/reconcile", key: "reconcile", perm: "reconcile:manage" }] },
  { key: "g_front", icon: "bed", items: [{ href: "/frontoffice", key: "frontoffice", perm: "fo:view" }, { href: "/shift", key: "shift", perm: "cash:shift" }, { href: "/ota", key: "ota", perm: "ota:view" }, { href: "/rooms", key: "rooms", perm: "rooms:view" }] },
  { key: "g_food", icon: "food", items: [{ href: "/restaurant", key: "restaurant", perm: "rest:order" }, { href: "/bar", key: "bar", perm: "bar:operate" }, { href: "/kds/REST", key: "kitchen", perm: "kds:view" }, { href: "/menu", key: "menu", perm: "rest:manage" }] },
  { key: "g_care", icon: "broom", items: [{ href: "/housekeeping", key: "housekeeping", perm: "hk:view" }, { href: "/maintenance", key: "maintenance", perm: "maint:report" }, { href: "/maintenance/equipment", key: "equipment", perm: "maint:equipment" }] },
  { key: "g_stock", icon: "box", items: [{ href: "/purchase", key: "purchase", perm: "purchase:view" }, { href: "/stock", key: "stock", perm: "stock:view" }, { href: "/items", key: "items", perm: "items:view" }] },
  { key: "g_money", icon: "chart", items: [{ href: "/accounts", key: "accounts", perm: "acc:view" }, { href: "/rentals", key: "rentals", perm: "rent:view" }] },
  { key: "g_people", icon: "users", items: [{ href: "/tasks", key: "tasks", perm: "tasks:do" }, { href: "/messages", key: "messages", perm: "msg:use" }, { href: "/cases", key: "cases", perm: "cases:log" }, { href: "/staff", key: "staff", perm: "staff:view" }, { href: "/staff/leave", key: "myleave", perm: "self:requests" }, { href: "/staff/payslips", key: "payslips", perm: "self:requests" }] },
  { key: "g_guests", icon: "heart", items: [{ href: "/crm", key: "crm", perm: "crm:view" }, { href: "/crm/offers", key: "offers", perm: "crm:offers" }] },
  { key: "g_records", icon: "folder", items: [{ href: "/documents", key: "documents", perm: "docs:view" }, { href: "/import", key: "import", perm: "import:run" }, { href: "/audit", key: "audit", perm: "audit:view" }] },
  { key: "g_admin", icon: "cog", items: [{ href: "/admin/users", key: "users", perm: "admin:users:manage" }, { href: "/admin/roles", key: "roles", perm: "admin:roles:manage" }, { href: "/admin/settings", key: "settings", perm: "admin:settings:manage" }, { href: "/admin/approval-policies", key: "policies", perm: "admin:approvals:policy" }] },
];

export async function Shell({ user, title, children, err, ok }: { user: SessionUser; title: string; children: React.ReactNode; err?: string; ok?: string }) {
  const t = translator(user.locale);
  const st = await getConnectivity();
  const unreviewed = await prisma.outage.count({ where: { endedAt: { not: null }, reviewedAt: null } });
  const alerts = can(user, "alerts:view") ? await openAlertCount() : 0;
  const groups: NavGroup[] = GROUPS.map((g) => ({ key: g.key, label: t(g.key as any), icon: g.icon, items: g.items.filter((i) => !i.perm || can(user, i.perm)).map((i) => ({ href: i.href, label: t(i.key as any), badge: i.key === "alerts" && alerts > 0 ? alerts : undefined })) })).filter((g) => g.items.length > 0);
  const initials = user.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return (
    <div>
      <Sidebar groups={groups} brand="RR Residency" sub="Hotel management" />
      <div className="lg:pl-72">
        <ConnBanner initial={{ online: st.online, otaWaiting: 0, alerts, unreviewed }} />
        <header className="sticky top-0 z-10 hidden items-center justify-between border-b border-slate-200 bg-white/90 px-8 py-3 backdrop-blur lg:flex">
          <div className="text-sm text-slate-500">{new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" })}</div>
          <UserMenu user={user} initials={initials} alerts={alerts} logout={t("logout")} />
        </header>
        <main className="mx-auto max-w-7xl p-4 sm:p-6 lg:p-8">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">{title}</h1>
            <div className="lg:hidden"><UserMenu user={user} initials={initials} alerts={alerts} logout={t("logout")} /></div>
          </div>
          {err && <div role="alert" className="mb-5 flex gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-800"><span aria-hidden className="font-bold">!</span><span>{err}</span></div>}
          {ok && <div role="status" className="mb-5 flex gap-3 rounded-xl border border-green-200 bg-green-50 p-4 text-green-800"><span aria-hidden className="font-bold">✓</span><span>{ok}</span></div>}
          {children}
        </main>
      </div>
    </div>
  );
}

function UserMenu({ user, initials, alerts, logout }: { user: SessionUser; initials: string; alerts: number; logout: string }) {
  return (
    <div className="flex items-center gap-3">
      {alerts > 0 && <Link href="/alerts" className="relative rounded-full p-2 text-slate-600 hover:bg-slate-100" aria-label={alerts + " alerts"}><svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0" /></svg><span className="absolute -right-0.5 -top-0.5 rounded-full bg-red-600 px-1.5 text-[11px] font-bold text-white">{alerts}</span></Link>}
      <details className="relative">
        <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 text-sm font-medium hover:bg-slate-50" aria-label="Language">
          <svg viewBox="0 0 24 24" className="h-4 w-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18" /></svg>
          {{ en: "English", ta: "தமிழ்", hi: "हिन्दी" }[user.locale as "en" | "ta" | "hi"] ?? "English"}
          <svg viewBox="0 0 24 24" className="h-4 w-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 9l6 6 6-6" /></svg>
        </summary>
        <form action={setLocaleAction} className="absolute right-0 z-30 mt-2 w-40 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl">
          {([["en", "English"], ["ta", "தமிழ்"], ["hi", "हिन्दी"]] as const).map(([code, full]) => (
            <button key={code} name="locale" value={code} className={"flex w-full items-center justify-between px-4 py-2.5 text-left text-sm hover:bg-slate-50 " + (user.locale === code ? "font-semibold text-slate-900" : "text-slate-600")}>{full}{user.locale === code && <span>✓</span>}</button>
          ))}
        </form>
      </details>
      <details className="relative">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-full border border-slate-200 bg-white py-1 pl-1 pr-3 hover:bg-slate-50">
          <span className="grid h-9 w-9 place-items-center rounded-full bg-slate-900 text-sm font-bold text-white">{initials}</span>
          <span className="text-sm font-medium">{user.name}</span>
        </summary>
        <div className="absolute right-0 z-30 mt-2 w-64 rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
          <div className="mb-3 border-b border-slate-100 pb-3"><div className="font-semibold">{user.name}</div><div className="text-xs text-slate-500">@{user.username}</div></div>
          <form action={logoutAction}><button className="w-full rounded-lg bg-slate-900 px-3 py-2.5 text-sm font-medium text-white hover:bg-slate-700">{logout}</button></form>
        </div>
      </details>
    </div>
  );
}

export const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{label}</span>{children}</label>
);
