import Link from "next/link";
import { can } from "@/core/rbac";
import type { SessionUser } from "@/core/auth";
import { translator } from "./i18n";
import { prisma } from "@/core/db";
import { getConnectivity } from "@/core/connectivity";
import { openAlertCount } from "@/core/alerts";
import { ConnBanner } from "./ConnBanner";
import { logoutAction, setLocaleAction } from "@/app/actions";

const NAV: { href: string; key: any; perm?: string }[] = [
  { href: "/", key: "dashboard" },
  { href: "/frontoffice", key: "frontoffice", perm: "fo:view" },
  { href: "/shift", key: "shift", perm: "cash:shift" },
  { href: "/ota", key: "ota", perm: "ota:view" },
  { href: "/housekeeping", key: "housekeeping", perm: "hk:view" },
  { href: "/maintenance", key: "maintenance", perm: "maint:report" },
  { href: "/restaurant", key: "restaurant", perm: "rest:order" },
  { href: "/bar", key: "bar", perm: "bar:operate" },
  { href: "/kds/REST", key: "kitchen", perm: "kds:view" },
  { href: "/stock", key: "stock", perm: "stock:view" },
  { href: "/menu", key: "menu", perm: "rest:manage" },
  { href: "/tasks", key: "tasks", perm: "tasks:do" },
  { href: "/messages", key: "messages", perm: "msg:use" },
  { href: "/crm", key: "crm", perm: "crm:view" },
  { href: "/cases", key: "cases", perm: "cases:log" },
  { href: "/documents", key: "documents", perm: "docs:view" },
  { href: "/purchase", key: "purchase", perm: "purchase:view" },
  { href: "/accounts", key: "accounts", perm: "acc:view" },
  { href: "/rentals", key: "rentals", perm: "rent:view" },
  { href: "/maintenance/equipment", key: "equipment", perm: "maint:equipment" },
  { href: "/staff/leave", key: "myleave", perm: "self:requests" },
  { href: "/staff/payslips", key: "payslips", perm: "self:requests" },
  { href: "/alerts", key: "alerts", perm: "alerts:view" },
  { href: "/reconcile", key: "reconcile", perm: "reconcile:manage" },
  { href: "/reports", key: "reports", perm: "reports:view" },
  { href: "/approvals", key: "approvals", perm: "approvals:view" },
  { href: "/rooms", key: "rooms", perm: "rooms:view" },
  { href: "/items", key: "items", perm: "items:view" },
  { href: "/staff", key: "staff", perm: "staff:view" },
  { href: "/import", key: "import", perm: "import:run" },
  { href: "/audit", key: "audit", perm: "audit:view" },
  { href: "/admin/users", key: "users", perm: "admin:users:manage" },
  { href: "/admin/roles", key: "roles", perm: "admin:roles:manage" },
  { href: "/admin/settings", key: "settings", perm: "admin:settings:manage" },
  { href: "/admin/approval-policies", key: "policies", perm: "admin:approvals:policy" },
];

export async function Shell({ user, title, children, err, ok }: { user: SessionUser; title: string; children: React.ReactNode; err?: string; ok?: string }) {
  const t = translator(user.locale);
  const st = await getConnectivity();
  const unreviewed = await prisma.outage.count({ where: { endedAt: { not: null }, reviewedAt: null } });
  const alerts = can(user, "alerts:view") ? await openAlertCount() : 0;
  return (
    <div>
    <ConnBanner initial={{ online: st.online, otaWaiting: 0, alerts, unreviewed }} />
    <div className="min-h-screen md:flex">
      <aside className="border-b border-slate-200 bg-white md:min-h-screen md:w-60 md:border-b-0 md:border-r">
        <div className="flex items-center justify-between p-4 md:block">
          <div className="text-lg font-bold">RR Residency</div>
          <div className="text-xs text-slate-500">{user.name}</div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-col md:overflow-visible">
          {NAV.filter((n) => !n.perm || can(user, n.perm)).map((n) => (
            <Link key={n.href} href={n.href} className="whitespace-nowrap rounded-lg px-3 py-3 text-sm font-medium hover:bg-slate-100">{t(n.key)}{n.key === "alerts" && alerts > 0 ? <span className="ml-2 rounded-full bg-red-600 px-2 text-xs text-white">{alerts}</span> : null}</Link>
          ))}
        </nav>
        <div className="flex items-center gap-2 p-3">
          <form action={setLocaleAction}>
            <select name="locale" defaultValue={user.locale} className="min-h-10 rounded border border-slate-300 px-2 text-sm" aria-label="Language">
              <option value="en">English</option><option value="ta">தமிழ்</option><option value="hi">हिन्दी</option>
            </select>
            <button className="ml-1 text-sm underline">Set</button>
          </form>
          <form action={logoutAction}><button className="text-sm underline">{t("logout")}</button></form>
        </div>
      </aside>
      <main className="flex-1 p-4 md:p-8">
        <h1 className="mb-4 text-2xl font-bold">{title}</h1>
        {err && <div role="alert" className="mb-4 rounded-lg border border-red-300 bg-red-50 p-3 text-red-800">{err}</div>}
        {ok && <div className="mb-4 rounded-lg border border-green-300 bg-green-50 p-3 text-green-800">{ok}</div>}
        {children}
      </main>
    </div>
    </div>
  );
}

export const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{label}</span>{children}</label>
);
