import { redirect } from "next/navigation";
import { getUser } from "@/lib/session";
import { changePasswordAction } from "../actions";

export default async function Account({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const u = await getUser(); if (!u) redirect("/login");
  const { err } = await searchParams;
  return (
    <main className="mx-auto max-w-sm p-6">
      <h1 className="mb-2 text-2xl font-bold">Set a new password</h1>
      <p className="mb-4 text-slate-500">{u.mustChangePassword ? "You must choose your own password before continuing." : "Change your password."}</p>
      {err && <div role="alert" className="mb-4 rounded-lg border border-red-300 bg-red-50 p-3 text-red-800">{err}</div>}
      <form action={changePasswordAction} className="card space-y-4">
        <label className="block text-sm font-medium">New password (8+ characters)<input name="password" type="password" required minLength={8} className="inp mt-1" /></label>
        <label className="block text-sm font-medium">Repeat it<input name="confirm" type="password" required className="inp mt-1" /></label>
        <button className="btn w-full">Save password</button>
      </form>
    </main>
  );
}
