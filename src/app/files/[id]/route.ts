import { NextResponse } from "next/server";
import { getUser } from "@/lib/session";
import { readAttachment } from "@/core/files";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await getUser())) return new NextResponse("Login needed", { status: 401 });
  const f = await readAttachment((await params).id);
  if (!f) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(f.data), { headers: { "content-type": f.meta.mime, "cache-control": "private, max-age=3600" } });
}
