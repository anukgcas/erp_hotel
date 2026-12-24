import { loginAction } from "../actions";

export default async function Login({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const { err } = await searchParams;
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center p-6">
      <h1 className="mb-1 text-2xl font-bold">RR Residency</h1>
      <p className="mb-6 text-slate-500">Hotel Mahi&apos;s Gateway, Coimbatore</p>
      {err && <div role="alert" className="mb-4 rounded-lg border border-red-300 bg-red-50 p-3 text-red-800">{err}</div>}
      <form action={loginAction} className="card space-y-4">
        <label className="block text-sm font-medium">Username<input name="username" autoComplete="username" autoFocus required className="inp mt-1" /></label>
        <label className="block text-sm font-medium">Password<input name="password" type="password" autoComplete="current-password" required className="inp mt-1" /></label>
        <button className="btn w-full">Log in</button>
      </form>
    </main>
  );
}
