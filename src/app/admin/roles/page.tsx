import { prisma } from "@/core/db";
import { PERMISSIONS } from "@/core/permissions";
import { pageUser } from "@/lib/session";
import { Shell } from "@/lib/shell";
import { saveRolePermsAction } from "../../actions";

export default async function Roles({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("admin:roles:manage"); const { err, ok } = await searchParams;
  const roles = await prisma.role.findMany({ include: { permissions: true, _count: { select: { users: true } } }, orderBy: { name: "asc" } });
  return (
    <Shell user={u} title="Roles and permissions" err={err} ok={ok}>
      <p className="mb-4 text-sm text-slate-500">Permissions are enforced on the server for every action. The admin role always keeps every permission.</p>
      <div className="space-y-3">
        {roles.map((r) => (
          <details key={r.id} className="card">
            <summary className="cursor-pointer font-medium">{r.name} <span className="text-sm text-slate-400">· {r._count.users} user(s) · {r.permissions.length} permission(s)</span></summary>
            <form action={saveRolePermsAction} className="mt-3"><input type="hidden" name="role" value={r.key} />
              <div className="grid gap-2 sm:grid-cols-2">
                {Object.entries(PERMISSIONS).map(([k, d]) => (
                  <label key={k} className="flex items-start gap-2 text-sm"><input type="checkbox" name="perm" value={k} defaultChecked={r.permissions.some((p) => p.permissionKey === k)} disabled={r.key === "admin"} className="mt-1 h-5 w-5" /><span><span className="font-medium">{k}</span><br /><span className="text-slate-500">{d}</span></span></label>
                ))}
              </div>
              {r.key !== "admin" && <button className="btn mt-3">Save {r.name}</button>}
            </form>
          </details>
        ))}
      </div>
    </Shell>
  );
}
