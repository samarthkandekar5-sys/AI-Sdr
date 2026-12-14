import { NextRequest, NextResponse } from "next/server";
import { sessionCookieName, verifySessionToken } from "@/lib/auth-session";

export async function proxy(request: NextRequest) {
  const password = process.env.APP_ACCESS_PASSWORD;
  const path = request.nextUrl.pathname;
  if (!password) return path === "/login" ? NextResponse.redirect(new URL("/", request.url)) : NextResponse.next();
  if (path === "/login" || path === "/api/auth/login" || path === "/api/cron/drip-sender" || path.startsWith("/portal/") || path.startsWith("/api/portal/")) return NextResponse.next();
  if (await verifySessionToken(request.cookies.get(sessionCookieName)?.value, password)) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("next", path);
  return NextResponse.redirect(loginUrl);
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
