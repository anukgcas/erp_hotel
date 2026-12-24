import type { SessionUser } from "./auth";

export class ForbiddenError extends Error {
  constructor(public permission: string) { super(`Not allowed: ${permission}`); }
}

export const can = (u: SessionUser | null, perm: string) => !!u && u.permissions.has(perm);

// Server-side guard. Every server action and route handler must call this (or `requireUser`).
export function requirePermission(u: SessionUser | null, perm: string): SessionUser {
  if (!u) throw new ForbiddenError("login");
  if (!u.permissions.has(perm)) throw new ForbiddenError(perm);
  return u;
}

export function requireUser(u: SessionUser | null): SessionUser {
  if (!u) throw new ForbiddenError("login");
  return u;
}
