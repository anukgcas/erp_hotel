import { prisma } from "../../src/core/db";
import { login } from "../../src/core/auth";
import { DEMO_PASSWORD } from "./demo";
const pages = "/ /account /accounts /alerts /approvals /audit /bar /cases /crm /crm/offers /documents /frontoffice /housekeeping /housekeeping/count /maintenance /maintenance/equipment /menu /messages /messages/announcements /ota /purchase /reconcile /rentals /reports /restaurant /rooms /shift /staff /staff/attendance /staff/leave /staff/more /staff/payroll /staff/payslips /stock /tasks /tasks/manage /items /admin/settings /admin/users /admin/roles /admin/approval-policies".split(" ");
(async () => {
  for (const u of "owner admin frontdesk accountant hr store manager bar supervisor hk hksup waiter kitchen tech maint".split(" ")) {
    const r: any = await login(u, DEMO_PASSWORD, {} as any);
    const token = r.token ?? r.session?.token ?? r;
    let ok = 0, redir = 0; const bad: string[] = [];
    for (const p of pages) {
      const res = await fetch("http://localhost:3000" + p, { headers: { cookie: "erp_session=" + token }, redirect: "manual" });
      if (res.status === 200) { ok++; const t = await res.text(); if (/Application error|Internal Server Error/.test(t)) bad.push(p + " (error text)"); } else if (res.status >= 300 && res.status < 400) redir++; else bad.push(p + " " + res.status);
    }
    console.log(u.padEnd(11), "ok", ok, "redirect", redir, bad.length ? "BAD " + bad.join(", ") : "");
  }
  await prisma.$disconnect();
})();
