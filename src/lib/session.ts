import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { userFromToken, type SessionUser } from "@/core/auth";
import { can } from "@/core/rbac";

export const COOKIE = "erp_session";

export async function getUser(): Promise<SessionUser | null> {
  return userFromToken((await cookies()).get(COOKIE)?.value);
}

// For pages: send anonymous users to login, and users without the permission home.
export async function pageUser(perm?: string): Promise<SessionUser> {
  const u = await getUser();
  if (!u) redirect("/login");
  if (u.mustChangePassword) redirect("/account");
  if (perm && !can(u, perm)) redirect("/?err=" + encodeURIComponent("You do not have access to that page"));
  return u;
}
