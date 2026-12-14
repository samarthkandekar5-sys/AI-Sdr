import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { SendingConfigSchema } from "@/lib/schemas/sending-config";
import { redactClientSecrets } from "@/lib/supabase/redact-client";

const ClientSchema = z.object({
  name: z.string().trim().min(1),
  company_name: z.string().trim().min(1),
  sender_name: z.string().trim().min(1),
  offer_description: z.string().trim().min(1),
  icp_pain_points: z.string().trim().min(1),
  case_studies: z.string().trim().optional().default(""),
  tone_guidelines: z.string().trim().optional().default(""),
  sending_config: SendingConfigSchema.optional(),
});

export async function GET() {
  try {
    const { data, error } = await createAdminClient().from("clients").select("*").order("created_at", { ascending: false });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ clients: data?.map(redactClientSecrets) });
  } catch (error) { return apiErrorResponse(error); }
}

export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = ClientSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  try {
    const { sending_config, ...fields } = parsed.data;
    const { data, error } = await createAdminClient().from("clients").insert({ ...fields, case_studies: fields.case_studies || null, tone_guidelines: fields.tone_guidelines || null, sending_config: sending_config ?? { provider: "manual_export", auto_push_on_approve: false } }).select().single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ client: redactClientSecrets(data) }, { status: 201 });
  } catch (error) { return apiErrorResponse(error); }
}
