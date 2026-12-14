import { NextResponse } from "next/server";
import { runDripCycle } from "@/lib/campaign/scheduler";
import { sessionCookieName, verifySessionToken } from "@/lib/auth-session";
import { apiErrorResponse } from "@/lib/api-error";

export const maxDuration = 60;

function cookieValue(request: Request, name: string) {
  const prefix = `${name}=`;
  return request.headers.get("cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length);
}

async function authorized(request: Request) {
  const password = process.env.APP_ACCESS_PASSWORD;
  const session = Boolean(password && await verifySessionToken(cookieValue(request, sessionCookieName), password));
  if (session) return true;
  const secret = process.env.CRON_SECRET;
  if (secret) {
    if (request.headers.get("authorization") === `Bearer ${secret}`) return true;
    const origin = request.headers.get("origin");
    const host = request.headers.get("host");
    if (!password && origin && host) {
      try { return new URL(origin).host === host; } catch { return false; }
    }
    return false;
  }
  return !password;
}

async function run(request: Request, body?: unknown) {
  if (!await authorized(request)) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  try {
    const options = body && typeof body === "object" ? body as { clientId?: string; forceSendOne?: boolean } : {};
    if (options.clientId && !/^[0-9a-f-]{36}$/i.test(options.clientId)) return NextResponse.json({ error: "Invalid clientId." }, { status: 400 });
    const clients = await runDripCycle({ clientId: options.clientId, forceSendOne: options.forceSendOne === true });
    return NextResponse.json({ clients });
  } catch (error) { return apiErrorResponse(error); }
}

export async function GET(request: Request) { return run(request); }

export async function POST(request: Request) {
  let body: unknown = {};
  try { const text = await request.text(); body = text ? JSON.parse(text) : {}; }
  catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  return run(request, body);
}
