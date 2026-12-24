import { PrismaClient } from "@prisma/client";
import { PERMISSIONS, DEFAULT_ROLES, APPROVAL_ACTIONS } from "../../src/core/permissions";

// Reference data every installation needs. Safe to re-run.
export async function seedBase(db: PrismaClient) {
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    await db.permission.upsert({ where: { key }, create: { key, description }, update: { description } });
  }
  for (const r of DEFAULT_ROLES) {
    const role = await db.role.upsert({ where: { key: r.key }, create: { key: r.key, name: r.name, system: true }, update: { name: r.name } });
    const have = await db.rolePermission.count({ where: { roleId: role.id } });
    if (have === 0) await db.rolePermission.createMany({ data: r.permissions.map((p) => ({ roleId: role.id, permissionKey: p })) });
  }
  // Admin always holds every permission, including ones added by later stages.
  const admin = await db.role.findUniqueOrThrow({ where: { key: "admin" } });
  for (const key of Object.keys(PERMISSIONS)) {
    await db.rolePermission.upsert({ where: { roleId_permissionKey: { roleId: admin.id, permissionKey: key } }, create: { roleId: admin.id, permissionKey: key }, update: {} });
  }
  // PLACEHOLDER policies: one level, owner approves everything. Real limits to be confirmed by the hotel.
  for (const a of APPROVAL_ACTIONS) {
    const p = await db.approvalPolicy.upsert({ where: { actionType: a.type }, create: { actionType: a.type, name: a.name }, update: {} });
    if ((await db.approvalPolicyLevel.count({ where: { policyId: p.id } })) === 0) {
      await db.approvalPolicyLevel.create({ data: { policyId: p.id, level: 1, minAmount: null, approverRoleKey: "owner" } });
    }
  }
}
