import { NextResponse, type NextRequest } from "next/server";

// Cheap gate only (cookie present). Real authorisation happens on the server in every page and action.
export function middleware(req: NextRequest) {
  const p = req.nextUrl.pathname;
  if (p.startsWith("/api/biometric/") || p.startsWith("/api/whatsapp/") || p.startsWith("/q/") || p === "/login" || p === "/sw.js" || p === "/manifest.webmanifest" || p === "/icon.svg") return NextResponse.next();
  if (!req.cookies.get("erp_session")) return NextResponse.redirect(new URL("/login", req.url));
  return NextResponse.next();
}
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
