import { NextResponse } from "next/server";

export function apiErrorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "An unexpected server error occurred.";
  const status = message.includes("environment variables are not configured") ? 503 : 500;
  return NextResponse.json({ error: message }, { status });
}
