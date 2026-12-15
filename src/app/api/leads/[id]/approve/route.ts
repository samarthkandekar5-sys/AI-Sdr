import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { draftGuardrailFailures, exactWordCount } from "@/lib/agents/copywriter";
import { cleanGmailError, sendViaMailbox } from "@/lib/email/gmail";
import { getLocalDateString, hasAccountDailyCapacity, recordAccountSend } from "@/lib/email/account-stats";
import type { Client } from "@/lib/supabase/types";

const LeadIdSchema = z.string().uuid();
const ApprovalSchema = z.object({
  subject: z.string().trim().min(1).optional(),
  body: z.string().trim().min(1).optional(),
  follow_up_body: z.string().trim().optional(),
  touch3_body: z.string().trim().optional(),
  touch4_body: z.string().trim().optional(),
  send_immediately: z.boolean().optional(),
}).default({});
type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  if (!LeadIdSchema.safeParse(id).success) return NextResponse.json({ error: "Invalid lead id." }, { status: 400 });
  let raw: unknown = {};
  try { const text = await request.text(); raw = text ? JSON.parse(text) : {}; } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  const parsed = ApprovalSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  try {
    const admin = createAdminClient();
    const { data: lead, error } = await admin.from("leads").select("*").eq("id", id).maybeSingle();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!lead) return NextResponse.json({ error: "Lead not found." }, { status: 404 });
    const { data: client, error: clientError } = await admin.from("clients").select("*").eq("id", lead.client_id).maybeSingle();
    if (clientError || !client) return NextResponse.json({ error: clientError?.message ?? "Client not found." }, { status: 404 });
    const subject = parsed.data.subject ?? lead.generated_subject;
    const body = parsed.data.body ?? lead.generated_email;
    const followUpBody = parsed.data.follow_up_body ?? lead.follow_up_body ?? "";
    if (!subject || !body) return NextResponse.json({ error: "A subject and email body are required before approval." }, { status: 400 });
    const word_count = exactWordCount(body);
    const rawSummary = lead.research_summary && typeof lead.research_summary === "object" && !Array.isArray(lead.research_summary)
      ? (lead.research_summary as Record<string, unknown>)
      : {};
    const existingExtras = rawSummary.sequence_extras && typeof rawSummary.sequence_extras === "object"
      ? (rawSummary.sequence_extras as Record<string, unknown>)
      : {};
    const touch3Body = parsed.data.touch3_body ?? (typeof existingExtras.touch3_body === "string" ? existingExtras.touch3_body : "");
    const touch4Body = parsed.data.touch4_body ?? (typeof existingExtras.touch4_body === "string" ? existingExtras.touch4_body : "");
    const guardrailFailures = draftGuardrailFailures({
      subject,
      body,
      follow_up_body: followUpBody || "Follow up if useful.",
      touch3_body: touch3Body,
      touch4_body: touch4Body,
      word_count,
    }, {
      leadCompany: lead.company_name,
      leadDomain: lead.company_domain,
      clientCompany: client.company_name,
    });
    if (guardrailFailures.length) return NextResponse.json({ error: `Draft failed safety checks: ${guardrailFailures.join("; ")}.` }, { status: 400 });
    const updatedSummary = {
      ...rawSummary,
      sequence_extras: { ...existingExtras, touch3_body: touch3Body, touch4_body: touch4Body },
    };
    const config = client.sending_config ?? { provider: "manual_export", auto_push_on_approve: false };
    const saveApproved = async () => {
      const saved = await admin.from("leads").update({
        status: "approved",
        generated_subject: subject,
        generated_email: body,
        follow_up_body: followUpBody,
        word_count,
        research_summary: updatedSummary,
        updated_at: new Date().toISOString(),
      }).eq("id", id).select().single();
      if (saved.error) throw new Error(saved.error.message);
      return saved.data;
    };
    let updated = await saveApproved();
    if (!parsed.data.send_immediately) return NextResponse.json({ lead: updated, message: "Draft approved and added to the campaign queue." });

    if (config.provider === "gmail" || config.provider === "smtp") {
      const accounts = config.accounts ?? [];
      if (!accounts.length) return NextResponse.json({ lead: updated, warning: "Approved and saved, but this client has no connected email account." });
      const verified = accounts.filter((item) => item.verified_at && item.app_password);
      const pool = verified.length ? verified : accounts;
      const timezone = (client.campaign_config as { timezone?: string } | null)?.timezone || "America/New_York";
      const localDate = getLocalDateString(timezone);
      const eligible = pool.filter((item) => hasAccountDailyCapacity(item, localDate));
      if (!eligible.length) {
        return NextResponse.json({
          lead: updated,
          warning: "Approved and queued, but every connected inbox has hit its daily send limit for today.",
        });
      }
      const lastIndex = pool.findIndex((item) => item.id === config.active_account_id);
      const eligibleIds = new Set(eligible.map((item) => item.id));
      const account = Array.from({ length: pool.length }, (_, offset) => pool[(lastIndex + 1 + offset) % pool.length]).find((item) => eligibleIds.has(item.id)) ?? eligible[0];
      try {
        const result = await sendViaMailbox(account, { to: lead.email, subject, text: body });
        const now = new Date().toISOString();
        const { data: freshClient } = await admin.from("clients").select("sending_config").eq("id", client.id).maybeSingle();
        const baseSendingConfig = (freshClient?.sending_config as Client["sending_config"] | undefined) ?? config;
        const updatedSendingConfig = recordAccountSend(baseSendingConfig, account.id, localDate, true);
        await admin.from("clients").update({ sending_config: updatedSendingConfig }).eq("id", client.id);
        const existingTracking = rawSummary.campaign_tracking && typeof rawSummary.campaign_tracking === "object"
          ? (rawSummary.campaign_tracking as Record<string, unknown>)
          : {};
        const immediateSummary = {
          ...updatedSummary,
          campaign_tracking: {
            ...existingTracking,
            sent_from_account_id: account.id,
          },
        };
        const sent = await admin.from("leads").update({ status: "sent", sent_at: now, gmail_message_id: result.messageId, research_summary: immediateSummary, updated_at: now }).eq("id", id).select().single();
        if (sent.error) return NextResponse.json({ lead: updated, warning: `Gmail accepted the email, but the local status could not be updated: ${sent.error.message}` });
        updated = sent.data;
        return NextResponse.json({ lead: updated, message: `Approved and sent from ${account.email}.` });
      } catch (error) {
        return NextResponse.json({ lead: updated, warning: `Approved and saved, but Gmail could not send the email: ${cleanGmailError(error)}` });
      }
    }

    let endpoint = ""; const headers: Record<string, string> = { "Content-Type": "application/json" }; let payload: unknown;
    if (config.provider === "instantly") {
      if (!config.api_key || !config.campaign_id) return NextResponse.json({ lead: updated, warning: "Approved and saved, but Instantly API key or campaign ID is not configured." });
      endpoint = "https://api.instantly.ai/api/v2/leads"; headers.Authorization = `Bearer ${config.api_key}`;
      payload = { campaign: config.campaign_id, email: lead.email, first_name: lead.first_name || "", last_name: lead.last_name || "", company_name: lead.company_name || "", custom_variables: { subject, body, follow_up_body: followUpBody } };
    } else if (config.provider === "smartlead") {
      if (!config.api_key || !config.campaign_id) return NextResponse.json({ lead: updated, warning: "Approved and saved, but Smartlead API key or campaign ID is not configured." });
      endpoint = `https://server.smartlead.ai/api/v1/campaigns/${encodeURIComponent(config.campaign_id)}/leads?api_key=${encodeURIComponent(config.api_key)}`;
      payload = { lead_list: [{ email: lead.email, first_name: lead.first_name || "", last_name: lead.last_name || "", company_name: lead.company_name || "", custom_fields: { subject, body, follow_up_body: followUpBody } }] };
    } else if (config.provider === "webhook") {
      if (!config.webhook_url) return NextResponse.json({ lead: updated, warning: "Approved and saved, but webhook URL is not configured." });
      try { const target = new URL(config.webhook_url); if (target.protocol !== "https:") throw new Error("Webhook URL must use HTTPS."); endpoint = target.toString(); }
      catch (cause) { return NextResponse.json({ lead: updated, warning: cause instanceof Error ? cause.message : "Webhook URL is invalid." }); }
      payload = { client_id: client.id, client_name: client.name, sender_name: client.sender_name, lead_id: lead.id, email: lead.email, first_name: lead.first_name, last_name: lead.last_name, company_name: lead.company_name, subject, body, follow_up_body: followUpBody, source_urls: lead.source_urls };
    } else return NextResponse.json({ lead: updated, warning: `Approved and saved, but sending provider "${String(config.provider)}" is not supported.` });
    try {
      const response = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000) });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        return NextResponse.json({ lead: updated, warning: `Approved and saved, but ${config.provider} returned ${response.status}${detail ? `: ${detail.slice(0, 300)}` : "."}` });
      }
      const sent = await admin.from("leads").update({ status: "sent", updated_at: new Date().toISOString() }).eq("id", id).select().single();
      if (sent.error) return NextResponse.json({ lead: updated, warning: `Sent to ${config.provider}, but the local status could not be updated: ${sent.error.message}` });
      updated = sent.data;
      return NextResponse.json({ lead: updated, message: `Approved and pushed to ${config.provider}.` });
    } catch (cause) {
      return NextResponse.json({ lead: updated, warning: `Approved and saved, but push to ${config.provider} failed: ${cause instanceof Error ? cause.message : "network error"}` });
    }
  } catch (cause) { return apiErrorResponse(cause); }
}
