import { pageUser } from "@/lib/session";
import { OutletPage } from "@/lib/outlet";

export const dynamic = "force-dynamic";
export default async function Restaurant({ searchParams }: { searchParams: Promise<{ table?: string; err?: string; ok?: string }> }) {
  const u = await pageUser("rest:order"); const q = await searchParams;
  return <OutletPage user={u} outlet="REST" table={q.table} err={q.err} ok={q.ok} />;
}
