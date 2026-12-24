import { loginAction } from "../actions";

export default async function Login({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const { err } = await searchParams;
  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <section className="relative hidden overflow-hidden bg-slate-900 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full bg-amber-300/[0.07]" />
        <div className="absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-indigo-400/[0.12]" />
        <div className="relative flex items-center gap-3"><div className="grid h-12 w-12 place-items-center rounded-xl bg-amber-400 text-xl font-extrabold text-slate-900">RR</div><div className="text-xl font-bold">RR Residency</div></div>
        <div className="relative">
          <h2 className="mb-4 text-4xl font-bold leading-tight text-white">Every department,<br />one calm screen.</h2>
          <p className="max-w-md text-lg text-slate-300">Rooms, restaurant, bar, stores, accounts, staff and guests, with approvals and a clear record of everything.</p>
        </div>
        <div className="relative text-sm text-slate-400">Hotel Mahi&apos;s Gateway, Coimbatore</div>
      </section>
      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-8 lg:hidden"><div className="mb-3 grid h-12 w-12 place-items-center rounded-xl bg-amber-400 text-xl font-extrabold text-slate-900">RR</div><div className="text-xl font-bold">RR Residency</div><div className="text-sm text-slate-500">Hotel Mahi&apos;s Gateway, Coimbatore</div></div>
          <h1 className="mb-1 text-2xl font-bold tracking-tight">Welcome back</h1>
          <p className="mb-6 text-slate-500">Log in with your own username and password.</p>
          {err && <div role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-red-800">{err}</div>}
          <form action={loginAction} className="card space-y-4 !p-6 shadow-lg">
            <label className="block text-sm font-medium text-slate-700">Username<input name="username" autoComplete="username" autoFocus required className="inp mt-1.5" /></label>
            <label className="block text-sm font-medium text-slate-700">Password<input name="password" type="password" autoComplete="current-password" required className="inp mt-1.5" /></label>
            <button className="btn w-full">Log in</button>
          </form>
        </div>
      </section>
    </main>
  );
}
