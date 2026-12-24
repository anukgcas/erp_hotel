import Link from "next/link";
import { can } from "@/core/rbac";
import type { SessionUser } from "@/core/auth";
import { translator } from "./i18n";
import { logoutAction, setLocaleAction } from "@/app/actions";

const NAV: { href: string; key: any; perm?: string }[] = [
  { href: "/", key: "dashboard" },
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

export function Shell({ user, title, children, err, ok }: { user: SessionUser; title: string; children: React.ReactNode; err?: string; ok?: string }) {
  const t = translator(user.locale);
  return (
    <div className="min-h-screen md:flex">
      <aside className="border-b border-slate-200 bg-white md:min-h-screen md:w-60 md:border-b-0 md:border-r">
        <div className="flex items-center justify-between p-4 md:block">
          <div className="text-lg font-bold">RR Residency</div>
          <div className="text-xs text-slate-500">{user.name}</div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-col md:overflow-visible">
          {NAV.filter((n) => !n.perm || can(user, n.perm)).map((n) => (
            <Link key={n.href} href={n.href} className="whitespace-nowrap rounded-lg px-3 py-3 text-sm font-medium hover:bg-slate-100">{t(n.key)}</Link>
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
  );
}

export const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">{label}</span>{children}</label>
);
