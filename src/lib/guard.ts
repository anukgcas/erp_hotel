import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

// Runs an action body; a thrown error becomes a visible message instead of a crash.
// The body may return a message, or { to, msg } to move on to another page (such as a new booking).
export async function guard(path: string, fn: () => Promise<string | void | { to: string; msg?: string }>): Promise<never> {
  let r: Awaited<ReturnType<typeof fn>>;
  try { r = await fn(); }
  catch (e: any) {
    if (e?.digest?.startsWith?.("NEXT_REDIRECT")) throw e;
    const m = e?.name === "ZodError" ? e.issues.map((i: any) => `${i.path.join(".")}: ${i.message}`).join("; ") : e?.message ?? "Something went wrong";
    return redirect(`${path}${path.includes("?") ? "&" : "?"}err=${encodeURIComponent(m)}`);
  }
  const to = typeof r === "object" && r ? r.to : path;
  const msg = (typeof r === "object" && r ? r.msg : r) || "Saved";
  revalidatePath(path.split("?")[0]); revalidatePath(to.split("?")[0]);
  return redirect(`${to}${to.includes("?") ? "&" : "?"}ok=${encodeURIComponent(msg)}`);
}
export const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
export const actor = (u: { id: string; name: string }) => ({ id: u.id, name: u.name });
