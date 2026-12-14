import { NextResponse } from "next/server";
import { z } from "zod";
import { createSessionToken, sessionCookieName, sessionLifetimeSeconds } from "@/lib/auth-session";

const LoginSchema = z.object({ password: z.string().min(1).max(500) });
async function passwordMatches(candidate: string, expected: string) {
  const [left, right] = await Promise.all([crypto.subtle.digest("SHA-256", new TextEncoder().encode(candidate)), crypto.subtle.digest("SHA-256", new TextEncoder().encode(expected))]);
  const a = new Uint8Array(left); const b = new Uint8Array(right); let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) mismatch |= a[index] ^ b[index];
  return mismatch === 0;
}
export async function POST(request: Request) {
  const configuredPassword = process.env.APP_ACCESS_PASSWORD;
  if (!configuredPassword) return NextResponse.json({ authenticated: true, protected: false });
  const origin = request.headers.get("origin");
  if (origin) {
    try { if (new URL(origin).origin !== new URL(request.url).origin) return NextResponse.json({ error: "Cross-origin login requests are not allowed." }, { status: 403 }); }
    catch { return NextResponse.json({ error: "Invalid request origin." }, { status: 403 }); }
  }
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = LoginSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Enter the access password." }, { status: 400 });
  if (!await passwordMatches(parsed.data.password, configuredPassword)) return NextResponse.json({ error: "Incorrect access password." }, { status: 401 });
  const response = NextResponse.json({ authenticated: true });
  response.cookies.set(sessionCookieName, await createSessionToken(configuredPassword), { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/", maxAge: sessionLifetimeSeconds });
  return response;
}
