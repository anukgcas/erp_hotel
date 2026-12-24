import { prisma } from "@/core/db";
import { pageUser } from "@/lib/session";
import { Shell, Field } from "@/lib/shell";
import { createUserAction, setUserRolesAction, toggleUserActiveAction, resetPasswordAction } from "../../actions";

export default async function Users({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string }> }) {
  const u = await pageUser("admin:users:manage"); const { err, ok } = await searchParams;
  const [users, roles] = await Promise.all([prisma.user.findMany({ include: { roles: { include: { role: true } } }, orderBy: { username: "asc" } }), prisma.role.findMany({ orderBy: { name: "asc" } })]);
  return (
    <Shell user={u} title="Users" err={err} ok={ok}>
      <form action={createUserAction} className="card mb-6 grid gap-3 sm:grid-cols-4">
        <Field label="Username"><input name="username" required className="inp" /></Field><Field label="Full name"><input name="name" required className="inp" /></Field>
        <Field label="First password"><input name="password" type="text" required minLength={8} className="inp" /></Field>
        <Field label="Language"><select name="locale" className="inp"><option value="en">English</option><option value="ta">தமிழ்</option><option value="hi">हिन्दी</option></select></Field>
        <fieldset className="sm:col-span-4"><legend className="mb-1 text-sm font-medium">Roles</legend><div className="flex flex-wrap gap-3">{roles.map((r) => <label key={r.id} className="flex items-center gap-1 text-sm"><input type="checkbox" name="roles" value={r.key} className="h-5 w-5" />{r.name}</label>)}</div></fieldset>
        <div className="sm:col-span-4"><button className="btn">Create user</button></div>
      </form>
      <div className="space-y-3">
        {users.map((x) => (
          <details key={x.id} className="card">
            <summary className="cursor-pointer font-medium">{x.name} <span className="text-slate-400">({x.username})</span> {!x.active && <span className="text-red-600">· deactivated</span>} <span className="text-sm text-slate-500">— {x.roles.map((r) => r.role.name).join(", ")}</span></summary>
            <form action={setUserRolesAction} className="mt-3 flex flex-wrap items-center gap-3"><input type="hidden" name="id" value={x.id} />
              {roles.map((r) => <label key={r.id} className="flex items-center gap-1 text-sm"><input type="checkbox" name="roles" value={r.key} defaultChecked={x.roles.some((ur) => ur.roleId === r.id)} className="h-5 w-5" />{r.name}</label>)}
              <button className="btn-sec">Save roles</button></form>
            <div className="mt-3 flex flex-wrap gap-3">
              <form action={resetPasswordAction} className="flex gap-2"><input type="hidden" name="id" value={x.id} /><input name="password" placeholder="New temporary password" minLength={8} required className="inp" /><button className="btn-sec">Reset password</button></form>
              <form action={toggleUserActiveAction}><input type="hidden" name="id" value={x.id} /><input type="hidden" name="active" value={String(!x.active)} /><button className={x.active ? "btn-danger" : "btn-sec"}>{x.active ? "Deactivate" : "Reactivate"}</button></form>
            </div>
          </details>
        ))}
      </div>
    </Shell>
  );
}
