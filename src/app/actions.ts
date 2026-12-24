"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/core/db";
import { login, logout } from "@/core/auth";
import { requirePermission, requireUser, can } from "@/core/rbac";
import { setSetting, coerceSetting } from "@/core/settings";
import { requestApproval, decide, cancelRequest } from "@/core/approvals";
import { parseMoney } from "@/core/money";
import * as md from "@/modules/masterdata";
import { runImport, IMPORT_KINDS } from "@/modules/import";
import { COOKIE, getUser } from "@/lib/session";

const back = (path: string, kind: "err" | "ok", msg: string): never => redirect(`${path}?${kind}=${encodeURIComponent(msg)}`);

// Runs an action body; any thrown error becomes a visible message instead of a crash.
async function guard(path: string, fn: () => Promise<string | void>): Promise<never> {
  let msg: string | void;
  try { msg = await fn(); }
  catch (e: any) {
    if (e?.digest?.startsWith?.("NEXT_REDIRECT")) throw e;
    const m = e?.name === "ZodError" ? e.issues.map((i: any) => `${i.path.join(".")}: ${i.message}`).join("; ") : e?.message ?? "Something went wrong";
    return back(path, "err", m);
  }
  revalidatePath(path);
  return back(path, "ok", msg || "Saved");
}
const actorOf = (u: { id: string; name: string }) => ({ id: u.id, name: u.name });
const s = (f: FormData, k: string) => String(f.get(k) ?? "");

// ---- session ----
export async function loginAction(f: FormData) {
  const r = await login(s(f, "username"), s(f, "password"));
  if (!r.ok) return back("/login", "err", r.error);
  (await cookies()).set(COOKIE, r.token, { httpOnly: true, sameSite: "lax", secure: process.env.COOKIE_SECURE === "true", path: "/", expires: r.expiresAt });
  redirect("/");
}
export async function logoutAction() {
  const c = await cookies(); const t = c.get(COOKIE)?.value;
  if (t) await logout(t);
  c.delete(COOKIE);
  redirect("/login");
}
export async function setLocaleAction(f: FormData) {
  const u = requireUser(await getUser());
  const locale = z.enum(["en", "ta", "hi"]).parse(s(f, "locale"));
  await prisma.user.update({ where: { id: u.id }, data: { locale } });
  redirect((await headers()).get("referer") ? new URL((await headers()).get("referer")!).pathname : "/");
}
export async function changePasswordAction(f: FormData) {
  const u = requireUser(await getUser());
  return guard("/account", async () => {
    if (s(f, "password") !== s(f, "confirm")) throw new Error("Passwords do not match");
    await md.changeOwnPassword(u.id, u.name, s(f, "password"));
    redirect("/");
  });
}

// ---- users and roles ----
export async function createUserAction(f: FormData) {
  const u = requirePermission(await getUser(), "admin:users:manage");
  return guard("/admin/users", async () => {
    const input = md.userSchema.parse({ username: s(f, "username"), name: s(f, "name"), password: s(f, "password"), roleKeys: f.getAll("roles").map(String), locale: s(f, "locale") || "en" });
    await md.createUser(actorOf(u), input);
    return "User created. They must change the password at first login.";
  });
}
export async function setUserRolesAction(f: FormData) {
  const u = requirePermission(await getUser(), "admin:users:manage");
  return guard("/admin/users", async () => {
    const id = s(f, "id");
    const keys = f.getAll("roles").map(String);
    if (id === u.id && !keys.includes("admin") && u.roleKeys.includes("admin")) throw new Error("You cannot remove your own admin role");
    if (keys.length === 0) throw new Error("Pick at least one role");
    await md.setUserRoles(actorOf(u), id, keys);
  });
}
export async function toggleUserActiveAction(f: FormData) {
  const u = requirePermission(await getUser(), "admin:users:manage");
  return guard("/admin/users", async () => {
    const id = s(f, "id");
    if (id === u.id) throw new Error("You cannot deactivate yourself");
    await md.setUserActive(actorOf(u), id, s(f, "active") === "true");
  });
}
export async function resetPasswordAction(f: FormData) {
  const u = requirePermission(await getUser(), "admin:users:manage");
  return guard("/admin/users", async () => { await md.resetPassword(actorOf(u), s(f, "id"), s(f, "password")); return "Password reset. They must change it at next login."; });
}
export async function saveRolePermsAction(f: FormData) {
  const u = requirePermission(await getUser(), "admin:roles:manage");
  return guard("/admin/roles", async () => { await md.setRolePermissions(actorOf(u), s(f, "role"), f.getAll("perm").map(String)); });
}

// ---- settings and approval policies ----
export async function saveSettingAction(f: FormData) {
  const u = requirePermission(await getUser(), "admin:settings:manage");
  return guard("/admin/settings", async () => {
    const key = s(f, "key"); const r = coerceSetting(key, s(f, "value"));
    if (!r.ok) throw new Error(`${key}: ${r.error}`);
    await setSetting(actorOf(u), key, r.value);
  });
}
export async function savePolicyAction(f: FormData) {
  const u = requirePermission(await getUser(), "admin:approvals:policy");
  return guard("/admin/approval-policies", async () => {
    const levels: { minAmount: string | null; approverRoleKey: string }[] = [];
    for (let i = 0; i < 4; i++) {
      const role = s(f, `role${i}`); if (!role) continue;
      const min = s(f, `min${i}`).trim();
      levels.push({ minAmount: min === "" ? null : min, approverRoleKey: role });
    }
    await md.setPolicyLevels(actorOf(u), s(f, "actionType"), s(f, "active") === "on", levels);
  });
}

// ---- approvals ----
export async function requestApprovalAction(f: FormData) {
  const u = requirePermission(await getUser(), "approvals:request");
  return guard("/approvals", async () => {
    const a = s(f, "amount").trim(); const amount = a ? parseMoney(a) : null;
    if (a && !amount) throw new Error("Amount must look like 1200 or 1200.50");
    await requestApproval(u, { actionType: s(f, "actionType"), reason: s(f, "reason"), amount });
    return "Request sent for approval";
  });
}
export async function decideAction(f: FormData) {
  const u = requirePermission(await getUser(), "approvals:view");
  return guard("/approvals", async () => {
    const d = s(f, "decision") === "approve" ? "APPROVED" : "REJECTED";
    const final = await decide(u, s(f, "id"), d, s(f, "comment"));
    return final === "PENDING" ? "Approved. Waiting for the next level." : final === "APPROVED" ? "Fully approved." : "Rejected.";
  });
}
export async function cancelRequestAction(f: FormData) {
  const u = requireUser(await getUser());
  return guard("/approvals", async () => { await cancelRequest(u, s(f, "id")); return "Request cancelled"; });
}

// ---- master data ----
export async function saveRoomTypeAction(f: FormData) {
  const u = requirePermission(await getUser(), "rooms:manage");
  return guard("/rooms", async () => { const i = md.schemas.roomType.parse({ code: s(f, "code"), name: s(f, "name"), baseRate: s(f, "baseRate"), capacity: s(f, "capacity") || "2" }); await prisma.$transaction((tx) => md.saveRoomType(tx, actorOf(u), i)); });
}
export async function saveRoomAction(f: FormData) {
  const u = requirePermission(await getUser(), "rooms:manage");
  return guard("/rooms", async () => { const i = md.schemas.room.parse({ number: s(f, "number"), floor: s(f, "floor") || "0", typeCode: s(f, "typeCode"), active: s(f, "active") || "yes", notes: s(f, "notes") }); await prisma.$transaction((tx) => md.saveRoom(tx, actorOf(u), i)); });
}
export async function saveItemAction(f: FormData) {
  const u = requirePermission(await getUser(), "items:manage");
  return guard("/items", async () => { const i = md.schemas.item.parse({ code: s(f, "code"), name: s(f, "name"), categoryCode: s(f, "categoryCode"), unitCode: s(f, "unitCode"), cost: s(f, "cost") || "0", reorderLevel: s(f, "reorderLevel") || "0", isLiquor: s(f, "isLiquor") || "no", active: s(f, "active") || "yes" }); await prisma.$transaction((tx) => md.saveItem(tx, actorOf(u), i)); });
}
export async function saveEmployeeAction(f: FormData) {
  const u = requirePermission(await getUser(), "staff:manage");
  return guard("/staff", async () => {
    const raw: Record<string, string> = { code: s(f, "code"), name: s(f, "name"), phone: s(f, "phone"), designation: s(f, "designation"), departmentCode: s(f, "departmentCode"), joinDate: s(f, "joinDate"), active: s(f, "active") || "yes" };
    // Only people allowed to see salaries may set or change them.
    if (can(u, "staff:salary:view") && s(f, "monthlySalary").trim() !== "") raw.monthlySalary = s(f, "monthlySalary");
    const i = md.schemas.employee.parse(raw);
    await prisma.$transaction((tx) => md.saveEmployee(tx, actorOf(u), i));
  });
}

// ---- import ----
export async function importAction(f: FormData) {
  const u = requirePermission(await getUser(), "import:run");
  let batchId = "";
  try {
    const kind = s(f, "kind");
    if (!IMPORT_KINDS[kind]) throw new Error("Pick what you are importing");
    const file = f.get("file");
    if (!(file instanceof File) || file.size === 0) throw new Error("Choose a CSV file");
    if (file.size > 5_000_000) throw new Error("File is too large (5 MB limit)");
    const r = await runImport(actorOf(u), kind, await file.text(), { commit: s(f, "mode") === "commit", filename: file.name });
    batchId = r.batchId!;
  } catch (e: any) { return back("/import", "err", e.message); }
  redirect(`/import?batch=${batchId}`);
}
