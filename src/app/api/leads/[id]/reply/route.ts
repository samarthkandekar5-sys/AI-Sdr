import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { apiErrorResponse } from "@/lib/api-error";
import { cleanGmailError, sendViaMailbox } from "@/lib/email/gmail";
import type { Json } from "@/lib/supabase/types";

const LeadIdSchema = z.string().uuid();
const ReplyPayloadSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  subject: z.string().trim().max(240).optional(),
});

type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  if (!LeadIdSchema.safeParse(id).success) {
    return NextResponse.json({ error: "Invalid lead id." }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const parsed = ReplyPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  try {
    const admin = createAdminClient();
    const { data: lead, error: leadErr } = await admin.from("leads").select("*").eq("id", id).maybeSingle();
    if (leadErr) return NextResponse.json({ error: leadErr.message }, { status: 500 });
    if (!lead) return NextResponse.json({ error: "Lead not found." }, { status: 404 });

    const { data: client, error: clientErr } = await admin.from("clients").select("*").eq("id", lead.client_id).maybeSingle();
    if (clientErr || !client) {
      return NextResponse.json({ error: clientErr?.message ?? "Client workspace not found." }, { status: 404 });
    }

    const accounts = (client.sending_config?.accounts ?? []).filter((a) => a.verified_at && a.app_password);
    if (!accounts.length) {
      return NextResponse.json({ error: "No verified sending inbox connected to reply from." }, { status: 400 });
    }

    const rawSummary = lead.research_summary && typeof lead.research_summary === "object" && !Array.isArray(lead.research_summary)
      ? (lead.research_summary as Record<string, unknown>)
      : {};
    const tracking = rawSummary.campaign_tracking && typeof rawSummary.campaign_tracking === "object" && !Array.isArray(rawSummary.campaign_tracking)
      ? (rawSummary.campaign_tracking as Record<string, unknown>)
      : {};
    const replyInfo = rawSummary.reply_info && typeof rawSummary.reply_info === "object" && !Array.isArray(rawSummary.reply_info)
      ? (rawSummary.reply_info as Record<string, unknown>)
      : {};

    const lockedId = typeof tracking.sent_from_account_id === "string" ? tracking.sent_from_account_id : undefined;
    const replyInboxEmail = typeof replyInfo.from_account === "string" ? replyInfo.from_account.toLowerCase() : undefined;

    const senderAccount =
      (lockedId ? accounts.find((a) => a.id === lockedId) : undefined) ??
      (replyInboxEmail ? accounts.find((a) => a.email.toLowerCase() === replyInboxEmail) : undefined) ??
      accounts.find((a) => a.id === client.sending_config.active_account_id) ??
      accounts[0];

    const baseSubject = parsed.data.subject || (typeof replyInfo.subject === "string" && replyInfo.subject) || lead.generated_subject || "Following up";
    const subject = /^re:/i.test(baseSubject) ? baseSubject : `Re: ${baseSubject}`;
    const inReplyTo = (typeof replyInfo.message_id === "string" && replyInfo.message_id) || lead.gmail_message_id || undefined;

    try {
      await sendViaMailbox(senderAccount, {
        to: lead.email,
        subject,
        text: parsed.data.message,
        ...(inReplyTo ? { inReplyTo } : {}),
      });
    } catch (sendErr) {
      return NextResponse.json({ error: cleanGmailError(sendErr) }, { status: 502 });
    }

    const nowIso = new Date().toISOString();
    const updatedSummary = {
      ...rawSummary,
      reply_info: {
        ...replyInfo,
        replied_back_at: nowIso,
        replied_back_body: parsed.data.message,
        replied_back_from: senderAccount.email,
        replied_back_subject: subject,
      },
    } as Json;

    const { data: updatedLead, error: saveErr } = await admin
      .from("leads")
      .update({ research_summary: updatedSummary, updated_at: nowIso })
      .eq("id", lead.id)
      .select()
      .single();
    if (saveErr) return NextResponse.json({ error: saveErr.message }, { status: 500 });

    return NextResponse.json({
      lead: updatedLead,
      message: `Reply sent to ${lead.email} from ${senderAccount.email}.`,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
