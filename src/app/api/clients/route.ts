import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { SendingConfigSchema } from "@/lib/schemas/sending-config";
import { redactClientSecrets } from "@/lib/supabase/redact-client";
import { reconcileSendingConfigFromLeads } from "@/lib/email/account-stats";
import { DEFAULT_CAMPAIGN_CONFIG } from "@/lib/supabase/types";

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
    const admin = createAdminClient();
    const { data, error } = await admin.from("clients").select("*").order("created_at", { ascending: false });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const { data: sentLeads } = await admin
      .from("leads")
      .select("client_id, sent_at, follow_up_sent_at, research_summary")
      .not("sent_at", "is", null);

    const leadsByClient = new Map<string, NonNullable<typeof sentLeads>>();
    for (const row of sentLeads ?? []) {
      const list = leadsByClient.get(row.client_id) ?? [];
      list.push(row);
      leadsByClient.set(row.client_id, list);
    }

    const clients = (data ?? []).map((client) => {
      const clientSent = leadsByClient.get(client.id);
      const timezone = client.campaign_config?.timezone ?? DEFAULT_CAMPAIGN_CONFIG.timezone;
      const sending_config = clientSent?.length
        ? reconcileSendingConfigFromLeads(client.sending_config, clientSent, timezone)
        : client.sending_config;
      return redactClientSecrets({ ...client, sending_config });
    });

    return NextResponse.json({ clients });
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
