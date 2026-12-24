"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

export type NavGroup = { key: string; label: string; icon: string; items: { href: string; label: string; badge?: number }[] };

const ICONS: Record<string, string> = {
  home: "M3 12l9-8 9 8M5 10v10h5v-6h4v6h5V10",
  bed: "M3 18V7M3 14h18v4M21 14v-2a3 3 0 00-3-3h-7v5M7 11h.01",
  food: "M6 3v8a2 2 0 002 2v8M10 3v6a2 2 0 01-2 2M18 3c-2 2-3 5-3 8h3v10",
  broom: "M14 3l7 7-4 1-4-4 1-4zM13 8L4 17l3 3 9-9",
  box: "M21 8l-9-5-9 5v8l9 5 9-5V8zM3 8l9 5 9-5M12 13v8",
  chart: "M4 20V10M10 20V4M16 20v-8M22 20H2",
  users: "M16 20v-2a4 4 0 00-4-4H7a4 4 0 00-4 4v2M9.5 10a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM21 20v-2a4 4 0 00-3-3.9M16 3.1a3.5 3.5 0 010 6.8",
  heart: "M20.8 5.6a5 5 0 00-7.1 0L12 7.3l-1.7-1.7a5 5 0 10-7.1 7.1L12 21.5l8.8-8.8a5 5 0 000-7.1z",
  folder: "M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z",
  cog: "M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z",
  menu: "M4 6h16M4 12h16M4 18h16",
  close: "M6 6l12 12M18 6L6 18",
  chev: "M9 6l6 6-6 6",
};
export const Icon = ({ name, className = "h-5 w-5" }: { name: string; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true"><path d={ICONS[name] ?? ICONS.home} /></svg>
);

function Links({ groups, path, onGo }: { groups: NavGroup[]; path: string; onGo?: () => void }) {
  const active = (h: string) => (h === "/" ? path === "/" : path === h || path.startsWith(h + "/"));
  // the most specific match wins, so "/maintenance" is not lit while on "/maintenance/equipment"
  const best = groups.flatMap((g) => g.items).filter((i) => active(i.href)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  return (
    <nav className="space-y-1 px-3 pb-6" aria-label="Main menu">
      {groups.map((g) => {
        const has = g.items.some((i) => i.href === best);
        const isOpen = process.env.NEXT_PUBLIC_STATIC_DEMO ? true : (open[g.key] ?? (has || g.key === "overview"));
        const badge = g.items.reduce((a, i) => a + (i.badge ?? 0), 0);
        return (
          <div key={g.key}>
            <button type="button" onClick={() => setOpen({ ...open, [g.key]: !isOpen })} aria-expanded={isOpen} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-semibold tracking-wide transition ${has ? "text-white" : "text-slate-300 hover:bg-white/5 hover:text-white"}`}>
              <Icon name={g.icon} className={`h-5 w-5 ${has ? "text-amber-400" : "text-slate-400"}`} />
              <span className="flex-1">{g.label}</span>
              {!isOpen && badge > 0 && <span className="rounded-full bg-red-500 px-1.5 text-[11px] font-bold text-white">{badge}</span>}
              <Icon name="chev" className={`h-4 w-4 text-slate-500 transition-transform ${isOpen ? "rotate-90" : ""}`} />
            </button>
            {isOpen && (
              <ul className="mb-2 ml-[1.35rem] mt-1 space-y-0.5 border-l border-white/10 pl-3">
                {g.items.map((i) => (
                  <li key={i.href}>
                    <Link href={i.href} onClick={onGo} aria-current={best === i.href ? "page" : undefined} className={`flex items-center justify-between rounded-md px-3 py-2 text-sm transition ${best === i.href ? "bg-amber-400/15 font-semibold text-amber-300" : "text-slate-400 hover:bg-white/5 hover:text-white"}`}>
                      <span>{i.label}</span>
                      {i.badge ? <span className="rounded-full bg-red-500 px-1.5 text-[11px] font-bold text-white">{i.badge}</span> : null}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}

export function Sidebar({ groups, brand, sub }: { groups: NavGroup[]; brand: string; sub: string }) {
  const path = usePathname(); const [drawer, setDrawer] = useState(false);
  useEffect(() => setDrawer(false), [path]);
  const head = (
    <div className="flex items-center gap-3 px-5 py-5">
      <div className="grid h-10 w-10 place-items-center rounded-xl bg-amber-400 text-lg font-extrabold text-slate-900">RR</div>
      <div><div className="font-bold leading-tight text-white">{brand}</div><div className="text-xs text-slate-400">{sub}</div></div>
    </div>
  );
  return (
    <>
      <div className="sticky top-0 z-30 flex items-center gap-3 bg-slate-900 px-4 py-3 text-white lg:hidden">
        <button type="button" onClick={() => setDrawer(true)} aria-label="Open menu" className="grid h-11 w-11 place-items-center rounded-lg hover:bg-white/10"><Icon name="menu" className="h-6 w-6" /></button>
        <div className="grid h-8 w-8 place-items-center rounded-lg bg-amber-400 text-sm font-extrabold text-slate-900">RR</div>
        <div className="font-semibold">{brand}</div>
      </div>
      {drawer && <div className="fixed inset-0 z-40 bg-slate-900/60 lg:hidden" onClick={() => setDrawer(false)} />}
      <aside className={`fixed inset-y-0 left-0 z-50 flex w-72 flex-col overflow-y-auto bg-slate-900 transition-transform lg:z-20 lg:translate-x-0 ${drawer ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="flex items-center justify-between">{head}<button type="button" onClick={() => setDrawer(false)} aria-label="Close menu" className="mr-3 grid h-10 w-10 place-items-center rounded-lg text-slate-300 hover:bg-white/10 lg:hidden"><Icon name="close" className="h-5 w-5" /></button></div>
        <Links groups={groups} path={path} onGo={() => setDrawer(false)} />
      </aside>
    </>
  );
}
