import { NextResponse } from "next/server";
import { getUser } from "@/lib/session";
import { readAttachment } from "@/core/files";
import { mayOpenAttachment } from "@/modules/documents";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getUser();
  if (!user) return new NextResponse("Login needed", { status: 401 });
  const id = (await params).id;
  // Papers in the document store are limited to the roles chosen for them.
  if (!(await mayOpenAttachment(user, id))) return new NextResponse("Not allowed", { status: 403 });
  const f = await readAttachment(id);
  if (!f) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(f.data), { headers: { "content-type": f.meta.mime, "cache-control": "private, max-age=3600" } });
}
