import { NextResponse } from "next/server";
import { getUser } from "@/lib/session";
import { checkInternet } from "@/core/connectivity";
import { openAlertCount } from "@/core/alerts";
import { prisma } from "@/core/db";

// Polled by every screen. Also re-checks the internet (at most every 20 s), so the warning appears within seconds.
export async function GET() {
  if (!(await getUser())) return NextResponse.json({ error: "login" }, { status: 401 });
  const st = await checkInternet({ maxAgeSec: 20 });
  const waiting = await prisma.outbox.count({ where: { status: "PENDING", kind: "OTA_PUSH" } });
  return NextResponse.json({ online: st.online, since: st.since ?? null, otaWaiting: waiting, alerts: await openAlertCount() }, { headers: { "cache-control": "no-store" } });
}
