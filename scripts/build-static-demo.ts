// Builds a static, read-only snapshot of the running app (npx next start -p 3100) into ./static-demo for Vercel.
import fs from "node:fs";
import path from "node:path";
import { prisma } from "../src/core/db";
import { login } from "../src/core/auth";
import { DEMO_PASSWORD } from "../prisma/seed/demo";

const BASE = "http://localhost:3100", OUT = path.resolve("static-demo");
const USERS: [string, string][] = [["owner", "Owner"], ["admin", "Administrator"], ["frontdesk", "Front desk"], ["accountant", "Accountant"], ["hr", "HR"], ["store", "Store keeper"], ["manager", "Department head"], ["bar", "Bar"], ["supervisor", "Front office supervisor"], ["hk", "Housekeeping"], ["hksup", "Housekeeping supervisor"], ["waiter", "Waiter"], ["kitchen", "Kitchen"], ["tech", "Technician"], ["maint", "Maintenance in-charge"]];
const SKIP = /^\/(api|files|_next|q\/|logout|login|import|kds)/;
const MAX = 90;

const slug = (p: string) => p === "/" ? "" : p.replace(/^\/|\/$/g, "").replace(/\?/g, "/__q_").replace(/[=&]/g, "-").replace(/[^\w\-\/.]/g, "_");
const norm = (h: string) => { const u = new URL(h, BASE); return u.pathname.replace(/(.)\/$/, "$1") + (u.search || ""); };

const INJECT = `<script>document.addEventListener("submit",function(e){e.preventDefault();alert("This is a read-only demo. Actions are disabled.")},true);document.addEventListener("click",function(e){var t=e.target.closest&&e.target.closest("button");if(!t)return;var a=document.querySelector("aside");if(t.getAttribute("aria-label")==="Open menu"){a.classList.remove("-translate-x-full");a.classList.add("translate-x-0")}if(t.getAttribute("aria-label")==="Close menu"){a.classList.add("-translate-x-full");a.classList.remove("translate-x-0")}});</script>`;
const bar = (name: string) => `<div style="position:fixed;bottom:12px;left:50%;transform:translateX(-50%);z-index:100;background:#fef3c7;color:#92400e;font:500 13px system-ui;padding:8px 16px;text-align:center;border:1px solid #fde68a;border-radius:999px;box-shadow:0 4px 14px rgba(0,0,0,.15)">Demo with sample data, read-only. Viewing as <b>${name}</b> · <a href="/" style="text-decoration:underline">switch user</a></div>`;

async function main() {
  await prisma.user.updateMany({ data: { locale: "en" } });
  fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
  fs.cpSync(".next/static", path.join(OUT, "_next/static"), { recursive: true });
  if (fs.existsSync("public")) fs.cpSync("public", OUT, { recursive: true });
  for (const [u, label] of USERS) {
    const r: any = await login(u, DEMO_PASSWORD); const cookie = "erp_session=" + r.token;
    const seen = new Set<string>(), queue = ["/"]; let n = 0;
    while (queue.length && n < MAX) {
      const p = queue.shift()!; if (seen.has(p)) continue; seen.add(p);
      const res = await fetch(BASE + p, { headers: { cookie }, redirect: "manual" }).catch(() => null);
      if (!res || res.status !== 200) continue;
      let html = await res.text(); n++;
      for (const m of html.matchAll(/href="(\/[^"#]*)"/g)) { const q = norm(m[1].replace(/&amp;/g, "&")); if (!SKIP.test(q) && !seen.has(q) && !queue.includes(q)) queue.push(q); }
      html = html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<link[^>]*as="script"[^>]*>/g, "")
        .replace(/href="(\/[^"#]*)"/g, (all, h) => { const q = norm(h.replace(/&amp;/g, "&")); if (/^\/(_next|manifest|icon|favicon)/.test(q) || /\.\w{2,4}$/.test(q.split("?")[0])) return all; if (SKIP.test(q)) return 'href="#"'; return `href="/s/${u}/${slug(q)}${slug(q) ? "/" : ""}"`; })
        .replace(/action="[^"]*"/g, 'action="#"')
        .replace(/<body([^>]*)>/, `<body$1>${bar(label)}`).replace("</body>", INJECT + "</body>");
      const dir = path.join(OUT, "s", u, slug(p)); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "index.html"), html);
    }
    console.log(u.padEnd(11), n, "pages");
  }
  const cards = USERS.map(([u, l]) => `<a class="c" href="/s/${u}/"><b>${l}</b><span>login: ${u}</span></a>`).join("");
  fs.writeFileSync(path.join(OUT, "index.html"), `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hotel Mahi's Gateway ERP, demo</title><style>body{margin:0;font-family:system-ui,sans-serif;background:#0f172a;color:#0f172a}main{max-width:880px;margin:0 auto;padding:48px 20px}h1{color:#fff;margin:0 0 6px}p{color:#94a3b8;margin:0 0 28px}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}.c{display:flex;flex-direction:column;gap:4px;background:#fff;border-radius:14px;padding:16px;text-decoration:none;color:inherit}.c:hover{background:#e2e8f0}.c span{font-size:13px;color:#64748b}</style></head><body><main><h1>Hotel Mahi's Gateway ERP</h1><p>Demo with sample data. Pick a role to see what that person sees. Read-only.</p><div class="g">${cards}</div></main></body></html>`);
  fs.writeFileSync("vercel.json", JSON.stringify({ framework: null, installCommand: "", buildCommand: "", outputDirectory: "static-demo", cleanUrls: true, trailingSlash: true }, null, 2));
  await prisma.$disconnect();
}
main();
