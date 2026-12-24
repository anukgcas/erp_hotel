import { NextResponse } from "next/server";
import { getUser } from "@/lib/session";
import { can } from "@/core/rbac";
import * as ac from "@/modules/accounts";

export async function GET(req: Request) {
  const u = await getUser();
  if (!u || !can(u, "acc:view")) return new NextResponse("Not allowed", { status: 403 });
  const p = new URL(req.url).searchParams; const from = p.get("from") ?? "", to = p.get("to") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return new NextResponse("Bad dates", { status: 400 });
  const csv = ac.taxReportCsv(await ac.taxReport(from, to));
  return new NextResponse(csv, { headers: { "content-type": "text/csv", "content-disposition": `attachment; filename="tax-${from}-${to}.csv"` } });
}
