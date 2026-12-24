// Shared helpers for the sample-activity loader (see activity.ts).
import { prisma } from "../../src/core/db";
import { login, userFromToken, type SessionUser } from "../../src/core/auth";
import { decide } from "../../src/core/approvals";
import { saveAttachment } from "../../src/core/files";
import { setNow, todayStr, d, iso, addDays } from "../../src/core/dates";
import { DEMO_PASSWORD } from "./demo";

export const TODAY = todayStr();
export const day = (n: number) => iso(addDays(d(TODAY), n));
let seedN = 7;
export const rnd = () => { seedN = (seedN * 9301 + 49297) % 233280; return seedN / 233280; };
export const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
const U: Record<string, SessionUser> = {};
export const as = async (name: string) => (U[name] ??= (await userFromToken(((await login(name, DEMO_PASSWORD)) as any).token))!);
export const log = (s: string) => console.log("  " + s);
export const stats = { failures: 0 };
export async function step(name: string, fn: () => Promise<unknown>) {
  if (process.env.ONLY && !process.env.ONLY.split("|").includes(name)) return;
  try { await fn(); log("ok   " + name); }
  catch (e: any) { stats.failures++; console.log("  FAIL " + name + ": " + String(e?.message ?? e).split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 400)); }
  finally { setNow(null); }
}
export const sys = { id: "system", name: "Demo data" };
export const approve = async (entityId: string, by = "owner") => {
  const r = await prisma.approvalRequest.findFirst({ where: { entityId, status: "PENDING" }, orderBy: { createdAt: "desc" } });
  if (r) await decide(await as(by), r.id, "APPROVED", "Approved (demo)");
};
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
export const file = async (entity = "Demo") => (await saveAttachment(sys, entity, "demo", { type: "image/png", size: PNG.length, bytes: async () => PNG })).id;
export const NAMES = ["Arjun Menon", "Priya Raman", "Karthik Subramanian", "Divya Nair", "Suresh Kumar", "Lakshmi Iyer", "Rahul Sharma", "Anita Desai", "Vikram Singh", "Meena Krishnan", "Faisal Ahmed", "Sunita Patel", "Ganesh Murugan", "Deepa Chandran", "Imran Khan", "Revathi Shankar", "Manoj Pillai", "Kavitha Rao", "Naveen Reddy", "Shalini Gupta", "Prakash Joshi", "Nisha Thomas", "Harish Babu", "Sangeetha Velu", "Rohit Verma", "Jyothi Bhat", "Ashok Kumar", "Pooja Mehta", "Senthil Nathan", "Fatima Begum"];
export const phone = (i: number) => "98" + String(40000000 + i * 7919).padStart(8, "0");
