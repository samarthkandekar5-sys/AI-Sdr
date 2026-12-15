import { NextResponse } from "next/server";
import { runDripCycle } from "@/lib/campaign/scheduler";
import { sessionCookieName, verifySessionToken } from "@/lib/auth-session";
import { apiErrorResponse } from "@/lib/api-error";

export const maxDuration = 60;

function cookieValue(request: Request, name: string) {
  const prefix = `${name}=`;
  return request.headers.get("cookie")?.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix))?.slice(prefix.length);
}

async function authorized(request: Request): Promise<{ ok: boolean; source: "cloud_cron" | "browser" }> {
  const secret = process.env.CRON_SECRET;
  const isVercelCron = Boolean(request.headers.get("x-vercel-cron"));
  if (secret && request.headers.get("authorization") === `Bearer ${secret}`) {
    return { ok: true, source: "cloud_cron" };
  }
  if (!secret && isVercelCron) {
    return { ok: true, source: "cloud_cron" };
  }

  const password = process.env.APP_ACCESS_PASSWORD;
  const session = Boolean(password && await verifySessionToken(cookieValue(request, sessionCookieName), password));
  if (session) return { ok: true, source: "browser" };

  if (secret) {
    const origin = request.headers.get("origin");
    const host = request.headers.get("host");
    if (!password && origin && host) {
      try { return { ok: new URL(origin).host === host, source: "browser" }; } catch { return { ok: false, source: "browser" }; }
    }
    return { ok: false, source: "browser" };
  }
  return { ok: !password, source: isVercelCron ? "cloud_cron" : "browser" };
}

async function run(request: Request, body?: unknown) {
  const auth = await authorized(request);
  if (!auth.ok) return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  try {
    const options = body && typeof body === "object" ? body as { clientId?: string; forceSendOne?: boolean } : {};
    if (options.clientId && !/^[0-9a-f-]{36}$/i.test(options.clientId)) return NextResponse.json({ error: "Invalid clientId." }, { status: 400 });
    const clients = await runDripCycle({ clientId: options.clientId, forceSendOne: options.forceSendOne === true, source: auth.source });
    return NextResponse.json({ clients, source: auth.source, server_time: new Date().toISOString() });
  } catch (error) { return apiErrorResponse(error); }
}

export async function GET(request: Request) { return run(request); }

export async function POST(request: Request) {
  let body: unknown = {};
  try { const text = await request.text(); body = text ? JSON.parse(text) : {}; }
  catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  return run(request, body);
}
