import { NextResponse } from "next/server";
import { z } from "zod";
import { optOutByPhone } from "@/modules/crm";

// WhatsApp tells us a guest replied. "STOP" (or similar) ends offers for that guest.
// Body: { "from": "9198xxxxxxxx", "text": "STOP" }, header x-webhook-secret = WHATSAPP_WEBHOOK_SECRET (set in .env).
const Body = z.object({ from: z.string().min(7), text: z.string() });
export async function POST(req: Request) {
  const secret = process.env.WHATSAPP_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "Not set up" }, { status: 503 });
  if (req.headers.get("x-webhook-secret") !== secret) return NextResponse.json({ error: "Not allowed" }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  if (/^\s*(stop|unsubscribe|cancel|end|quit|no more)\b/i.test(p.data.text)) return NextResponse.json({ optedOut: await optOutByPhone(p.data.from) });
  return NextResponse.json({ ignored: true });
}
