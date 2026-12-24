import { z } from "zod";
import Decimal from "decimal.js";
import { prisma, type Tx } from "@/core/db";
import { audit, type Actor } from "@/core/audit";
import { hashPassword, validatePasswordStrength } from "@/core/auth";
import { parseMoney } from "@/core/money";

const code = z.string().trim().min(1).max(40);
const name = z.string().trim().min(1).max(120);
const money = z.string().trim().transform((s, ctx) => {
  const d = parseMoney(s); if (!d) { ctx.addIssue({ code: "custom", message: "must be an amount like 1200 or 1200.50" }); return z.NEVER; } return d;
});
const qty = z.string().trim().transform((s, ctx) => {
  if (!/^\d+(\.\d{1,3})?$/.test(s.replace(/,/g, ""))) { ctx.addIssue({ code: "custom", message: "must be a number" }); return z.NEVER; } return new Decimal(s.replace(/,/g, ""));
});
const bool = z.string().trim().toLowerCase().transform((s, ctx) => {
  if (["yes", "y", "true", "1"].includes(s)) return true;
  if (["no", "n", "false", "0", ""].includes(s)) return false;
  ctx.addIssue({ code: "custom", message: "must be yes or no" }); return z.NEVER;
});
const optDate = z.string().trim().transform((s, ctx) => {
  if (!s) return null;
  const d = new Date(s + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(d.getTime())) { ctx.addIssue({ code: "custom", message: "use YYYY-MM-DD" }); return z.NEVER; }
  return d;
});
const opt = z.string().trim().transform((s) => (s === "" ? null : s));
const int = z.string().trim().transform((s, ctx) => { if (!/^-?\d+$/.test(s)) { ctx.addIssue({ code: "custom", message: "must be a whole number" }); return z.NEVER; } return Number(s); });

export class RefError extends Error {}
async function must<T>(p: Promise<T | null>, what: string, key: string): Promise<T> {
  const r = await p; if (!r) throw new RefError(`${what} "${key}" does not exist`); return r;
}

// ---- Each upsert returns "created" | "updated" and writes an audit row. ----
type Res = "created" | "updated";
async function upsertLogged<T extends { id: string }>(tx: Tx, actor: Actor, entity: string, existing: T | null, create: () => Promise<T>, update: () => Promise<T>): Promise<Res> {
  if (existing) { const n = await update(); await audit(tx, actor, { action: `${entity.toLowerCase()}.update`, entity, entityId: n.id, oldValue: existing, newValue: n }); return "updated"; }
  const n = await create(); await audit(tx, actor, { action: `${entity.toLowerCase()}.create`, entity, entityId: n.id, newValue: n }); return "created";
}

export const schemas = {
  department: z.object({ code, name }),
  unit: z.object({ code, name }),
  itemCategory: z.object({ code, name }),
  roomType: z.object({ code, name, baseRate: money, capacity: int.default(2) }),
  room: z.object({ number: code, floor: int.default(0), typeCode: code, active: bool.default(true), notes: opt.default("") }),
  item: z.object({ code, name, categoryCode: code, unitCode: code, cost: money.default(new Decimal(0)), reorderLevel: qty.default(new Decimal(0)), isLiquor: bool.default(false), active: bool.default(true) }),
  employee: z.object({ code, name, phone: opt.default(""), designation: opt.default(""), departmentCode: opt.default(""), joinDate: optDate.default(null), monthlySalary: money.optional(), active: bool.default(true) }),
};
// Defaults above are applied to already-stringified inputs; callers pass strings (form fields / CSV cells).

export async function saveDepartment(tx: Tx, a: Actor, i: z.infer<typeof schemas.department>) {
  const e = await tx.department.findUnique({ where: { code: i.code } });
  return upsertLogged(tx, a, "Department", e, () => tx.department.create({ data: i }), () => tx.department.update({ where: { code: i.code }, data: { name: i.name } }));
}
export async function saveUnit(tx: Tx, a: Actor, i: z.infer<typeof schemas.unit>) {
  const e = await tx.unit.findUnique({ where: { code: i.code } });
  return upsertLogged(tx, a, "Unit", e, () => tx.unit.create({ data: i }), () => tx.unit.update({ where: { code: i.code }, data: { name: i.name } }));
}
export async function saveItemCategory(tx: Tx, a: Actor, i: z.infer<typeof schemas.itemCategory>) {
  const e = await tx.itemCategory.findUnique({ where: { code: i.code } });
  return upsertLogged(tx, a, "ItemCategory", e, () => tx.itemCategory.create({ data: i }), () => tx.itemCategory.update({ where: { code: i.code }, data: { name: i.name } }));
}
export async function saveRoomType(tx: Tx, a: Actor, i: z.infer<typeof schemas.roomType>) {
  const e = await tx.roomType.findUnique({ where: { code: i.code } });
  return upsertLogged(tx, a, "RoomType", e, () => tx.roomType.create({ data: i }), () => tx.roomType.update({ where: { code: i.code }, data: { name: i.name, baseRate: i.baseRate, capacity: i.capacity } }));
}
export async function saveRoom(tx: Tx, a: Actor, i: z.infer<typeof schemas.room>) {
  const type = await must(tx.roomType.findUnique({ where: { code: i.typeCode } }), "Room type", i.typeCode);
  const data = { number: i.number, floor: i.floor, typeId: type.id, active: i.active, notes: i.notes };
  const e = await tx.room.findUnique({ where: { number: i.number } });
  return upsertLogged(tx, a, "Room", e, () => tx.room.create({ data }), () => tx.room.update({ where: { number: i.number }, data }));
}
export async function saveItem(tx: Tx, a: Actor, i: z.infer<typeof schemas.item>) {
  const cat = await must(tx.itemCategory.findUnique({ where: { code: i.categoryCode } }), "Category", i.categoryCode);
  const unit = await must(tx.unit.findUnique({ where: { code: i.unitCode } }), "Unit", i.unitCode);
  const data = { code: i.code, name: i.name, categoryId: cat.id, unitId: unit.id, cost: i.cost, reorderLevel: i.reorderLevel, isLiquor: i.isLiquor, active: i.active };
  const e = await tx.item.findUnique({ where: { code: i.code } });
  return upsertLogged(tx, a, "Item", e, () => tx.item.create({ data }), () => tx.item.update({ where: { code: i.code }, data }));
}
export async function saveEmployee(tx: Tx, a: Actor, i: z.infer<typeof schemas.employee>) {
  const dept = i.departmentCode ? await must(tx.department.findUnique({ where: { code: i.departmentCode } }), "Department", i.departmentCode) : null;
  const data = { code: i.code, name: i.name, phone: i.phone, designation: i.designation, departmentId: dept?.id ?? null, joinDate: i.joinDate, status: i.active ? ("ACTIVE" as const) : ("LEFT" as const), ...(i.monthlySalary !== undefined ? { monthlySalary: i.monthlySalary } : {}) };
  const e = await tx.employee.findUnique({ where: { code: i.code } });
  // Salary figures are redacted from the audit trail's readable fields? No: the log is permission-gated (audit:view).
  return upsertLogged(tx, a, "Employee", e, () => tx.employee.create({ data }), () => tx.employee.update({ where: { code: i.code }, data }));
}

// ---- Users and roles ----
export const userSchema = z.object({
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/, "3-30 letters, numbers, . _ -"),
  name, password: z.string(), roleKeys: z.array(z.string()).min(1, "Pick at least one role"), locale: z.enum(["en", "ta", "hi"]).default("en"),
});

export async function createUser(a: Actor, input: z.infer<typeof userSchema>) {
  const weak = validatePasswordStrength(input.password); if (weak) throw new Error(weak);
  return prisma.$transaction(async (tx) => {
    if (await tx.user.findUnique({ where: { username: input.username } })) throw new Error("Username already taken");
    const roles = await tx.role.findMany({ where: { key: { in: input.roleKeys } } });
    if (roles.length !== input.roleKeys.length) throw new Error("Unknown role");
    const u = await tx.user.create({ data: { username: input.username, name: input.name, locale: input.locale, passwordHash: hashPassword(input.password), mustChangePassword: true, roles: { create: roles.map((r) => ({ roleId: r.id })) } } });
    await audit(tx, a, { action: "user.create", entity: "User", entityId: u.id, newValue: { username: u.username, roles: input.roleKeys } });
    return u;
  });
}

export async function setUserRoles(a: Actor, userId: string, roleKeys: string[]) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.userRole.findMany({ where: { userId }, include: { role: true } });
    const roles = await tx.role.findMany({ where: { key: { in: roleKeys } } });
    await tx.userRole.deleteMany({ where: { userId } });
    await tx.userRole.createMany({ data: roles.map((r) => ({ userId, roleId: r.id })) });
    await audit(tx, a, { action: "user.roles", entity: "User", entityId: userId, oldValue: before.map((b) => b.role.key), newValue: roleKeys });
  });
}

export async function setUserActive(a: Actor, userId: string, active: boolean) {
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { active } });
    if (!active) await tx.session.deleteMany({ where: { userId } });
    await audit(tx, a, { action: active ? "user.activate" : "user.deactivate", entity: "User", entityId: userId });
  });
}

export async function resetPassword(a: Actor, userId: string, password: string) {
  const weak = validatePasswordStrength(password); if (weak) throw new Error(weak);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash: hashPassword(password), mustChangePassword: true, failedLogins: 0, lockedUntil: null } });
    await tx.session.deleteMany({ where: { userId } });
    await audit(tx, a, { action: "user.password_reset", entity: "User", entityId: userId });
  });
}

export async function changeOwnPassword(userId: string, name: string, password: string) {
  const weak = validatePasswordStrength(password); if (weak) throw new Error(weak);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash: hashPassword(password), mustChangePassword: false } });
    await audit(tx, { id: userId, name }, { action: "user.password_change", entity: "User", entityId: userId });
  });
}

export async function setRolePermissions(a: Actor, roleKey: string, perms: string[]) {
  await prisma.$transaction(async (tx) => {
    const role = await tx.role.findUnique({ where: { key: roleKey }, include: { permissions: true } });
    if (!role) throw new Error("Unknown role");
    if (role.key === "admin") throw new Error("The admin role always keeps every permission");
    const valid = await tx.permission.findMany({ where: { key: { in: perms } } });
    await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
    await tx.rolePermission.createMany({ data: valid.map((p) => ({ roleId: role.id, permissionKey: p.key })) });
    await audit(tx, a, { action: "role.permissions", entity: "Role", entityId: role.key, oldValue: role.permissions.map((p) => p.permissionKey).sort(), newValue: valid.map((p) => p.key).sort() });
  });
}

// ---- Approval policy editing ----
export async function setPolicyLevels(a: Actor, actionType: string, active: boolean, levels: { minAmount: string | null; approverRoleKey: string }[]) {
  await prisma.$transaction(async (tx) => {
    const p = await tx.approvalPolicy.findUnique({ where: { actionType }, include: { levels: true } });
    if (!p) throw new Error("Unknown policy");
    if (active && levels.length === 0) throw new Error("An active policy needs at least one approver level");
    for (const l of levels) {
      if (!(await tx.role.findUnique({ where: { key: l.approverRoleKey } }))) throw new Error("Unknown role " + l.approverRoleKey);
      if (l.minAmount !== null && !parseMoney(l.minAmount)) throw new Error("Bad amount " + l.minAmount);
    }
    await tx.approvalPolicyLevel.deleteMany({ where: { policyId: p.id } });
    await tx.approvalPolicyLevel.createMany({ data: levels.map((l, i) => ({ policyId: p.id, level: i + 1, minAmount: l.minAmount === null ? null : parseMoney(l.minAmount)!, approverRoleKey: l.approverRoleKey })) });
    await tx.approvalPolicy.update({ where: { id: p.id }, data: { active } });
    await audit(tx, a, { action: "approval_policy.change", entity: "ApprovalPolicy", entityId: actionType, oldValue: { active: p.active, levels: p.levels }, newValue: { active, levels } });
  });
}
