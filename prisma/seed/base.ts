import { PrismaClient } from "@prisma/client";
import { CHART } from "../../src/modules/accounts/chart";
import { PERMISSIONS, DEFAULT_ROLES, APPROVAL_ACTIONS } from "../../src/core/permissions";

// Reference data every installation needs. Safe to re-run.
export async function seedBase(db: PrismaClient) {
  const newPerms: string[] = [];
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    if (!(await db.permission.findUnique({ where: { key } }))) newPerms.push(key);
    await db.permission.upsert({ where: { key }, create: { key, description }, update: { description } });
  }
  for (const r of DEFAULT_ROLES) {
    const existed = await db.role.findUnique({ where: { key: r.key } });
    const role = existed ?? (await db.role.create({ data: { key: r.key, name: r.name, system: true } }));
    const have = await db.rolePermission.count({ where: { roleId: role.id } });
    // New role, or never customised: give it the defaults. Otherwise only hand it permissions that are brand new
    // in this release, so an admin's deliberate removals are never undone.
    const grant = !existed || have === 0 ? r.permissions : r.permissions.filter((p) => newPerms.includes(p));
    for (const p of grant) {
      await db.rolePermission.upsert({ where: { roleId_permissionKey: { roleId: role.id, permissionKey: p } }, create: { roleId: role.id, permissionKey: p }, update: {} });
    }
  }
  // Admin always holds every permission.
  const admin = await db.role.findUniqueOrThrow({ where: { key: "admin" } });
  for (const key of Object.keys(PERMISSIONS)) {
    await db.rolePermission.upsert({ where: { roleId_permissionKey: { roleId: admin.id, permissionKey: key } }, create: { roleId: admin.id, permissionKey: key }, update: {} });
  }
  // Starting chart of accounts (safe to re-run; never renames what the accountant changed).
  for (const c of CHART) await db.account.upsert({ where: { sysKey: c.sysKey }, create: c, update: {} });
  // PLACEHOLDER policies: one level, owner approves everything. Real limits to be confirmed by the hotel.
  for (const a of APPROVAL_ACTIONS) {
    const p = await db.approvalPolicy.upsert({ where: { actionType: a.type }, create: { actionType: a.type, name: a.name }, update: {} });
    if ((await db.approvalPolicyLevel.count({ where: { policyId: p.id } })) === 0) {
      await db.approvalPolicyLevel.create({ data: { policyId: p.id, level: 1, minAmount: null, approverRoleKey: "owner" } });
    }
  }
}
