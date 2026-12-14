import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";

const RequestSchema = z.object({ reason: z.string().trim().max(1000).optional() }).default({});
export async function POST(request: Request, context: RouteContext<"/api/leads/[id]/reject">) {
  const { id } = await context.params;
  if (!z.string().uuid().safeParse(id).success) return NextResponse.json({ error: "Invalid lead id." }, { status: 400 });
  let body: unknown = {};
  try { const text = await request.text(); body = text ? JSON.parse(text) : {}; } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  try {
    const { data, error } = await createAdminClient().from("leads").update({ status: "rejected", rejection_reason: parsed.data.reason || "Rejected during review", updated_at: new Date().toISOString() }).eq("id", id).select().maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "Lead not found." }, { status: 404 });
    return NextResponse.json({ lead: data });
  } catch (error) { return apiErrorResponse(error); }
}
