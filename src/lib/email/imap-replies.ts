import { ImapFlow } from "imapflow";
import { z } from "zod";
import { callStructuredLLM } from "@/lib/agents/llm";
import { sendReplyAlert } from "@/lib/notifications/alerts";
import { createAdminClient } from "@/lib/supabase/server";
import type { Client, GmailAccount, Json, Lead } from "@/lib/supabase/types";

const ReplyTriageSchema = z.object({
  sentiment: z.enum(["positive", "objection", "ooo", "unsubscribe", "neutral"]),
  snippet: z.string().min(1).max(400),
  suggested_reply: z.string().max(500).optional().default(""),
});

export type ReplyCheckSummary = {
  checked_accounts: number;
  replies_detected: number;
  bounces_detected: number;
  errors: string[];
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function extractReadableBody(rawSource: Buffer | undefined): string {
  if (!rawSource) return "";
  const raw = rawSource.toString("utf8").slice(0, 16_000);
  const splitIdx = raw.search(/\r?\n\r?\n/);
  const bodyPart = splitIdx >= 0 ? raw.slice(splitIdx + 2) : raw;
  const plain = bodyPart
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/=\r?\n/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.slice(0, 1_500);
}

async function fetchAccountMessages(account: GmailAccount, since: Date) {
  const isSmtp = account.account_type === "smtp";
  const host = isSmtp ? account.imap_host?.trim() : "imap.gmail.com";
  if (!host) return [];
  const port = isSmtp ? (account.imap_port ?? 993) : 993;
  const secure = isSmtp ? (account.imap_secure ?? true) : true;
  const user = isSmtp ? (account.smtp_username?.trim() || account.email) : account.email;
  const pass = isSmtp ? account.app_password : account.app_password.replace(/\s+/g, "");

  const client = new ImapFlow({
    host,
    port,
    secure,
    auth: { user, pass },
    logger: false,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  const messages: Array<{ from: string; subject: string; text: string; date: string }> = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX");
    try {
      const uids = await client.search({ since }, { uid: true });
      const list = Array.isArray(uids) ? uids.slice(-60) : [];
      if (list.length) {
        for await (const msg of client.fetch(list, { envelope: true, source: true }, { uid: true })) {
          const from = msg.envelope?.from?.[0]?.address?.trim().toLowerCase() ?? "";
          if (!from) continue;
          const subject = msg.envelope?.subject ?? "";
          const text = extractReadableBody(msg.source);
          const date = msg.envelope?.date ? new Date(msg.envelope.date).toISOString() : new Date().toISOString();
          messages.push({ from, subject, text, date });
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
  return messages;
}

/** Scans connected Gmail inboxes via IMAP for prospect replies and bounces, classifies sentiment, stops follow-ups, and fires alerts. */
export async function syncClientReplies(client: Client): Promise<ReplyCheckSummary> {
  const admin = createAdminClient();
  const accounts = (client.sending_config?.accounts ?? []).filter((a) => a.verified_at && a.app_password);
  const summary: ReplyCheckSummary = { checked_accounts: 0, replies_detected: 0, bounces_detected: 0, errors: [] };
  if (!accounts.length) return summary;

  const { data: sentLeads, error: leadsError } = await admin
    .from("leads")
    .select("*")
    .eq("client_id", client.id)
    .eq("status", "sent");
  if (leadsError || !sentLeads?.length) return summary;

  const leadByEmail = new Map<string, Lead>();
  for (const lead of sentLeads as Lead[]) {
    const existingSummary = asObject(lead.research_summary);
    if (existingSummary.reply_info) continue;
    leadByEmail.set(lead.email.toLowerCase(), lead);
  }
  if (!leadByEmail.size) return summary;

  const since = new Date(Date.now() - 7 * 86_400_000);

  for (const account of accounts) {
    try {
      const messages = await fetchAccountMessages(account, since);
      summary.checked_accounts += 1;

      for (const msg of messages) {
        const isBounce =
          msg.from.includes("mailer-daemon") ||
          msg.from.includes("postmaster@") ||
          /delivery status notification|address not found|undelivered/i.test(msg.subject);

        if (isBounce) {
          const lowerText = msg.text.toLowerCase();
          for (const [email, lead] of leadByEmail.entries()) {
            if (lowerText.includes(email)) {
              const prevSummary = asObject(lead.research_summary);
              const nextSummary = {
                ...prevSummary,
                reply_info: {
                  replied_at: msg.date,
                  sentiment: "bounce",
                  snippet: msg.text.slice(0, 220) || "Delivery failed (bounced)",
                },
              } as Json;
              await admin.from("leads").update({
                status: "rejected",
                rejection_reason: "Bounced — address unreachable",
                research_summary: nextSummary,
                updated_at: new Date().toISOString(),
              }).eq("id", lead.id).eq("client_id", client.id);
              leadByEmail.delete(email);
              summary.bounces_detected += 1;
            }
          }
          continue;
        }

        const matchedLead = leadByEmail.get(msg.from);
        if (!matchedLead) continue;

        const triage = await callStructuredLLM({
          provider: "groq",
          systemPrompt: `Classify this cold email reply into sentiment:
- positive: interested, asks questions, open to meeting or seeing info
- objection: declines politely, bad timing, already has vendor
- ooo: automated out-of-office / vacation responder
- unsubscribe: asks to stop emailing / remove from list
- neutral: unclear or generic acknowledgment
Also write a clean 1-2 sentence snippet summarizing the reply and a brief natural suggested_reply (empty for ooo/unsubscribe).`,
          userPrompt: `Subject: ${msg.subject}\nBody:\n${msg.text || "(empty body)"}`,
          schema: ReplyTriageSchema,
          temperature: 0.2,
        }).catch(() => ({
          sentiment: "neutral" as const,
          snippet: msg.text.slice(0, 200) || msg.subject || "Reply received",
          suggested_reply: "",
        }));

        const prevSummary = asObject(matchedLead.research_summary);
        const replyInfo: Record<string, Json> = {
          replied_at: msg.date,
          sentiment: triage.sentiment,
          snippet: triage.snippet,
          suggested_reply: triage.suggested_reply || "",
          from_account: account.email,
        };

        if (triage.sentiment === "ooo") {
          replyInfo.pause_until = new Date(Date.now() + 7 * 86_400_000).toISOString();
          await admin.from("leads").update({
            research_summary: { ...prevSummary, reply_info: replyInfo } as Json,
            updated_at: new Date().toISOString(),
          }).eq("id", matchedLead.id).eq("client_id", client.id);
        } else {
          if (triage.sentiment === "unsubscribe") {
            await admin
              .from("suppression_list")
              .upsert({ type: "email", value: matchedLead.email.toLowerCase() }, { onConflict: "type,value" });
          }
          await admin.from("leads").update({
            status: "rejected",
            rejection_reason: `Replied (${triage.sentiment}): ${triage.snippet}`,
            research_summary: { ...prevSummary, reply_info: replyInfo } as Json,
            updated_at: new Date().toISOString(),
          }).eq("id", matchedLead.id).eq("client_id", client.id);

          await sendReplyAlert({
            client,
            lead: matchedLead,
            sentiment: triage.sentiment,
            snippet: triage.snippet,
            suggestedReply: triage.suggested_reply,
          });
        }

        leadByEmail.delete(msg.from);
        summary.replies_detected += 1;
      }
    } catch (error) {
      summary.errors.push(`${account.email}: ${error instanceof Error ? error.message : "IMAP check failed"}`);
    }
  }

  return summary;
}
