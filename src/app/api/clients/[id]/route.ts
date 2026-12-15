import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { SendingConfigSchema } from "@/lib/schemas/sending-config";
import { redactClientSecrets } from "@/lib/supabase/redact-client";
import { reconcileSendingConfigFromLeads } from "@/lib/email/account-stats";
import { DEFAULT_CAMPAIGN_CONFIG, type CampaignConfig, type Client } from "@/lib/supabase/types";

const CampaignConfigSchema = z.object({
  is_active: z.boolean().optional(), auto_research_on_upload: z.boolean().optional(), timezone: z.string().min(1).optional(),
  window_start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(), window_end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  active_days: z.array(z.number().int().min(0).max(6)).optional(), min_gap_minutes: z.number().int().min(1).max(1440).optional(),
  max_gap_minutes: z.number().int().min(1).max(1440).optional(), daily_limit: z.number().int().min(1).max(1000).optional(),
  auto_follow_up: z.boolean().optional(), follow_up_days: z.number().int().min(1).max(90).optional(),
  touch3_days: z.number().int().min(2).max(90).optional(), touch4_days: z.number().int().min(3).max(90).optional(),
  alert_webhook_url: z.string().trim().max(500).optional(),
  telegram_bot_token: z.string().trim().max(200).optional(),
  telegram_chat_id: z.string().trim().max(100).optional(),
  reply_forward_email: z.union([z.literal(""), z.string().trim().email()]).optional(),
  paused_reason: z.string().nullable().optional(),
  portal_token: z.string().trim().max(100).optional(),
  last_sent_at: z.string().datetime().nullable().optional(), next_send_after: z.string().datetime().nullable().optional(),
}).refine((value) => value.min_gap_minutes === undefined || value.max_gap_minutes === undefined || value.min_gap_minutes <= value.max_gap_minutes, "Minimum gap cannot exceed maximum gap.");

const ClientIdSchema = z.string().uuid();
const UpdateClientSchema = z.object({
  name: z.string().trim().min(1).optional(),
  company_name: z.string().trim().min(1).optional(),
  sender_name: z.string().trim().min(1).optional(),
  offer_description: z.string().trim().min(1).optional(),
  icp_pain_points: z.string().trim().min(1).optional(),
  case_studies: z.string().trim().optional(),
  tone_guidelines: z.string().trim().optional(),
  sending_config: SendingConfigSchema.optional(),
  campaign_config: CampaignConfigSchema.optional(),
}).refine((body) => Object.keys(body).length > 0, "Provide at least one field to update.");

export async function GET(_request: Request, context: RouteContext<"/api/clients/[id]">) {
  const { id } = await context.params;
  if (!ClientIdSchema.safeParse(id).success) return NextResponse.json({ error: "Invalid client id." }, { status: 400 });
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.from("clients").select("*").eq("id", id).maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    const { data: sentLeads } = await admin
      .from("leads")
      .select("sent_at, follow_up_sent_at, research_summary")
      .eq("client_id", id)
      .not("sent_at", "is", null);
    const timezone = data.campaign_config?.timezone ?? DEFAULT_CAMPAIGN_CONFIG.timezone;
    const reconciledSending = sentLeads?.length
      ? reconcileSendingConfigFromLeads(data.sending_config, sentLeads, timezone)
      : data.sending_config;
    return NextResponse.json({ client: redactClientSecrets({ ...data, sending_config: reconciledSending }) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: RouteContext<"/api/clients/[id]">) {
  const { id } = await context.params;
  if (!ClientIdSchema.safeParse(id).success) return NextResponse.json({ error: "Invalid client id." }, { status: 400 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = UpdateClientSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const { case_studies, tone_guidelines, campaign_config, ...contextFields } = parsed.data;
  const update = {
    ...contextFields,
    ...(case_studies !== undefined ? { case_studies: case_studies || null } : {}),
    ...(tone_guidelines !== undefined ? { tone_guidelines: tone_guidelines || null } : {}),
    ...(campaign_config ? { campaign_config: { ...DEFAULT_CAMPAIGN_CONFIG, ...campaign_config } as CampaignConfig } : {}),
  };
  try {
    const admin = createAdminClient();
    if (update.sending_config || update.campaign_config) {
      const { data: existing } = await admin.from("clients").select("sending_config,campaign_config").eq("id", id).maybeSingle();
      if (update.sending_config) {
        const prev = existing?.sending_config;
        if (!update.sending_config.api_key && prev?.api_key) update.sending_config.api_key = prev.api_key;
        if (!update.sending_config.accounts && prev?.accounts) update.sending_config.accounts = prev.accounts;
        else if (update.sending_config.accounts && prev?.accounts) {
          update.sending_config.accounts = update.sending_config.accounts.map((acc) => {
            const old = prev.accounts?.find((o) => o.id === acc.id);
            return old && !acc.app_password ? { ...acc, app_password: old.app_password } : acc;
          });
        }
        if (!update.sending_config.active_account_id && prev?.active_account_id) update.sending_config.active_account_id = prev.active_account_id;
      }
      if (update.campaign_config) {
        try { new Intl.DateTimeFormat("en-US", { timeZone: update.campaign_config.timezone ?? existing?.campaign_config?.timezone ?? DEFAULT_CAMPAIGN_CONFIG.timezone }); }
        catch { return NextResponse.json({ error: "Campaign timezone must be a valid IANA timezone." }, { status: 400 }); }
        const mergedCampaign = { ...DEFAULT_CAMPAIGN_CONFIG, ...(existing?.campaign_config ?? {}), ...update.campaign_config } as CampaignConfig;
        if (!update.campaign_config.telegram_bot_token && existing?.campaign_config?.telegram_bot_token) {
          mergedCampaign.telegram_bot_token = existing.campaign_config.telegram_bot_token;
        }
        if (existing?.campaign_config?.last_reply_sync_at) mergedCampaign.last_reply_sync_at = existing.campaign_config.last_reply_sync_at;
        if (existing?.campaign_config?.last_cloud_cron_at) mergedCampaign.last_cloud_cron_at = existing.campaign_config.last_cloud_cron_at;
        if (existing?.campaign_config?.last_cloud_cron_source) mergedCampaign.last_cloud_cron_source = existing.campaign_config.last_cloud_cron_source;
        if (existing?.campaign_config?.drip_lock_until) mergedCampaign.drip_lock_until = existing.campaign_config.drip_lock_until;
        if (update.campaign_config.is_active === true) mergedCampaign.paused_reason = null;
        if (existing?.campaign_config?.last_sent_at && (!update.campaign_config.last_sent_at || new Date(existing.campaign_config.last_sent_at) > new Date(update.campaign_config.last_sent_at))) {
          mergedCampaign.last_sent_at = existing.campaign_config.last_sent_at;
        }
        if (existing?.campaign_config?.next_send_after && (!update.campaign_config.next_send_after || new Date(existing.campaign_config.next_send_after) > new Date(update.campaign_config.next_send_after))) {
          mergedCampaign.next_send_after = existing.campaign_config.next_send_after;
        }
        update.campaign_config = mergedCampaign;
      }
    }
    const { data, error } = await admin.from("clients").update({ ...update, updated_at: new Date().toISOString() } as Partial<Client>).eq("id", id).select().maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    return NextResponse.json({ client: redactClientSecrets(data) });
  } catch (error) { return apiErrorResponse(error); }
}

export async function DELETE(_request: Request, context: RouteContext<"/api/clients/[id]">) {
  const { id } = await context.params;
  if (!ClientIdSchema.safeParse(id).success) return NextResponse.json({ error: "Invalid client id." }, { status: 400 });
  try {
    const admin = createAdminClient();
    const { error: leadsError } = await admin.from("leads").delete().eq("client_id", id);
    if (leadsError) return NextResponse.json({ error: leadsError.message }, { status: 500 });
    const { data, error } = await admin.from("clients").delete().eq("id", id).select("id").maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "Client not found." }, { status: 404 });
    return NextResponse.json({ deleted: true, id: data.id });
  } catch (error) { return apiErrorResponse(error); }
}
