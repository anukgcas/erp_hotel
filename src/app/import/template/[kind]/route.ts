import { getUser } from "@/lib/session";
import { can } from "@/core/rbac";
import { IMPORT_KINDS, templateCsv } from "@/modules/import";

export async function GET(_req: Request, ctx: { params: Promise<{ kind: string }> }) {
  const u = await getUser();
  if (!can(u, "import:run")) return new Response("Forbidden", { status: 403 });
  const { kind } = await ctx.params;
  if (!IMPORT_KINDS[kind]) return new Response("Not found", { status: 404 });
  return new Response(templateCsv(kind), { headers: { "content-type": "text/csv", "content-disposition": `attachment; filename="${kind}-template.csv"` } });
}
