import { NextResponse } from "next/server";
import { z } from "zod";
import { ingestPunches } from "@/modules/staff";

// The attendance device sends: { "device": "GATE1", "punches": [{ "userId": "17", "at": "2026-12-24T09:02:11+05:30" }] }
// with its secret in the "x-device-key" header. No login is involved: the key identifies the device.
const body = z.object({ device: z.string().min(1), punches: z.array(z.object({ userId: z.union([z.string(), z.number()]).transform(String), at: z.string() })).max(5000) });

export async function POST(req: Request) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  try {
    return NextResponse.json(await ingestPunches(parsed.data.device, req.headers.get("x-device-key") ?? "", parsed.data.punches));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? "Failed" }, { status: e?.message === "Device not recognised" ? 401 : 400 });
  }
}
