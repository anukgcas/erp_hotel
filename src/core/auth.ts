import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { prisma } from "./db";
import { audit } from "./audit";

const SESSION_HOURS = 12;
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const h = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${h.toString("hex")}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [alg, saltHex, hashHex] = stored.split("$");
  if (alg !== "scrypt") return false;
  const h = scryptSync(pw, Buffer.from(saltHex, "hex"), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(hashHex, "hex");
  return h.length === expected.length && timingSafeEqual(h, expected);
}

export function validatePasswordStrength(pw: string): string | null {
  if (pw.length < 8) return "Password must be at least 8 characters";
  return null;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export type LoginResult = { ok: true; token: string; expiresAt: Date } | { ok: false; error: string };

export async function login(username: string, password: string): Promise<LoginResult> {
  const user = await prisma.user.findUnique({ where: { username: username.trim().toLowerCase() } });
  const generic = { ok: false as const, error: "Wrong username or password" };
  if (!user || !user.active) return generic;
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    return { ok: false, error: "Account locked for a few minutes after repeated failures" };
  }
  if (!verifyPassword(password, user.passwordHash)) {
    const fails = user.failedLogins + 1;
    const lock = fails >= MAX_FAILS;
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { failedLogins: lock ? 0 : fails, lockedUntil: lock ? new Date(Date.now() + LOCK_MINUTES * 60000) : null },
      });
      if (lock) await audit(tx, { id: user.id, name: user.name }, { action: "auth.locked", entity: "User", entityId: user.id });
    });
    return generic;
  }
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 3600_000);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
    await tx.session.create({ data: { id: sha(token), userId: user.id, expiresAt } });
    await audit(tx, { id: user.id, name: user.name }, { action: "auth.login", entity: "User", entityId: user.id });
  });
  return { ok: true, token, expiresAt };
}

export async function logout(token: string) {
  await prisma.session.deleteMany({ where: { id: sha(token) } });
}

export type SessionUser = {
  id: string; username: string; name: string; locale: string;
  roleKeys: string[]; permissions: Set<string>; mustChangePassword: boolean;
};

export async function userFromToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const s = await prisma.session.findUnique({
    where: { id: sha(token) },
    include: { user: { include: { roles: { include: { role: { include: { permissions: true } } } } } } },
  });
  if (!s || s.expiresAt < new Date() || !s.user.active) return null;
  const roleKeys = s.user.roles.map((r) => r.role.key);
  const permissions = new Set(s.user.roles.flatMap((r) => r.role.permissions.map((p) => p.permissionKey)));
  const u = s.user;
  return { id: u.id, username: u.username, name: u.name, locale: u.locale, roleKeys, permissions, mustChangePassword: u.mustChangePassword };
}
