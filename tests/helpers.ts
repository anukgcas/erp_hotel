import { prisma } from "@/core/db";
import { hashPassword, login, userFromToken, type SessionUser } from "@/core/auth";
import { seedBase } from "../prisma/seed/base";

// The test DB is persistent, so every run uses unique usernames instead of wiping data.
const RUN = Date.now().toString(36);
export const uname = (s: string) => `${s}_${RUN}`;
export const PW = "Test@12345";

let seeded = false;
export async function ensureBase() { if (!seeded) { await seedBase(prisma); seeded = true; } }

export async function makeUser(base: string, roleKeys: string[]): Promise<SessionUser> {
  await ensureBase();
  const username = uname(base);
  const roles = await prisma.role.findMany({ where: { key: { in: roleKeys } } });
  await prisma.user.create({ data: { username, name: username, passwordHash: hashPassword(PW), roles: { create: roles.map((r) => ({ roleId: r.id })) } } });
  return reload(base);
}

export async function reload(base: string): Promise<SessionUser> {
  const r = await login(uname(base), PW);
  if (!r.ok) throw new Error("login failed in helper: " + r.error);
  return (await userFromToken(r.token))!;
}
