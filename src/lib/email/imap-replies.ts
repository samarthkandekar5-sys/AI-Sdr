import { ImapFlow } from "imapflow";
import { z } from "zod";
import { callStructuredLLM } from "@/lib/agents/llm";
import { sendViaMailbox } from "@/lib/email/gmail";
import { sendReplyAlert } from "@/lib/notifications/alerts";
import { createAdminClient } from "@/lib/supabase/server";
import { DEFAULT_CAMPAIGN_CONFIG, type Client, type GmailAccount, type Json, type Lead } from "@/lib/supabase/types";

const ReplyTriageSchema = z.object({
  sentiment: z.enum(["positive", "objection", "ooo", "unsubscribe", "neutral"]),
  snippet: z.string().min(1).max(400),
  suggested_reply: z.string().max(500).optional().default(""),
});

export type ReplyCheckSummary = {
  checked_accounts: number;
  replies_detected: number;
  replies_forwarded: number;
  bounces_detected: number;
  errors: string[];
};

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function getReplyForwardTarget(client: Client): string {
  const configured = client.campaign_config?.reply_forward_email;
  if (configured !== undefined) return configured.trim();
  return DEFAULT_CAMPAIGN_CONFIG.reply_forward_email?.trim() || "";
}

function decodeMimeContent(raw: string): string {
  // Decode base64-encoded MIME text parts if present (common in Apple Mail / Outlook).
  const b64Matches = [...raw.matchAll(/Content-Type:\s*text\/(?:plain|html)[^\r\n]*(?:;[^\r\n]*)*\r?\n(?:[^\r\n]+\r?\n)*?Content-Transfer-Encoding:\s*base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]{16,})/gi)];
  let combined = b64Matches.length
    ? b64Matches.map((m) => Buffer.from(m[1].replace(/\s+/g, ""), "base64").toString("utf8")).join("\n\n")
    : raw;
  // Also decode quoted-printable soft line breaks and UTF-8 =XX byte sequences.
  combined = combined
    .replace(/=\r?\n/g, "")
    .replace(/(?:=[0-9A-F]{2})+/gi, (seq) => {
      try {
        const bytes = seq.split("=").filter(Boolean).map((h) => parseInt(h, 16));
        return Buffer.from(bytes).toString("utf8");
      } catch {
        return seq;
      }
    });
  return combined;
}

function extractReadableBody(rawSource: Buffer | undefined): string {
  if (!rawSource) return "";
  const raw = rawSource.toString("utf8").slice(0, 48_000);
  const splitIdx = raw.search(/\r?\n\r?\n/);
  const bodyPart = decodeMimeContent(splitIdx >= 0 ? raw.slice(splitIdx + 2) : raw);
  const plain = bodyPart
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    // Preserve angle-bracketed email addresses (<user@domain.com>) before stripping HTML tags.
    .replace(/<([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})>/gi, " $1 ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.slice(0, 3_000);
}

function isBounceMessage(from: string, subject: string): boolean {
  return (
    from.includes("mailer-daemon") ||
    from.includes("postmaster@") ||
    /delivery status notification|address not found|undelivered/i.test(subject)
  );
}

async function fetchAccountMessages(account: GmailAccount, since: Date, targetEmails: Set<string>) {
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
    connectionTimeout: 8_000,
    greetingTimeout: 8_000,
    socketTimeout: 12_000,
  });

  const messages: Array<{ from: string; subject: string; text: string; rawLower: string; date: string; messageId: string }> = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock("INBOX");
    try {
      const uids = await client.search({ since }, { uid: true });
      const list = Array.isArray(uids) ? uids.slice(-150) : [];
      if (list.length) {
        const candidates: Array<{ uid: number; from: string; subject: string; date: string; messageId: string }> = [];
        for await (const msg of client.fetch(list, { envelope: true }, { uid: true })) {
          const from = msg.envelope?.from?.[0]?.address?.trim().toLowerCase() ?? "";
          const replyTo = msg.envelope?.replyTo?.[0]?.address?.trim().toLowerCase() ?? "";
          if ((!from && !replyTo) || typeof msg.uid !== "number") continue;
          const subject = msg.envelope?.subject ?? "";
          const matchedAddress = targetEmails.has(from) ? from : (replyTo && targetEmails.has(replyTo) ? replyTo : "");
          if (!isBounceMessage(from, subject) && !matchedAddress) continue;
          const date = msg.envelope?.date ? new Date(msg.envelope.date).toISOString() : new Date().toISOString();
          const messageId = msg.envelope?.messageId?.trim() ?? "";
          candidates.push({ uid: msg.uid, from: matchedAddress || from, subject, date, messageId });
        }

        if (candidates.length) {
          const bodyByUid = new Map<number, { text: string; rawLower: string }>();
          for await (const full of client.fetch(candidates.map((c) => c.uid), { source: true }, { uid: true })) {
            if (typeof full.uid === "number") {
              bodyByUid.set(full.uid, {
                text: extractReadableBody(full.source),
                rawLower: full.source ? full.source.toString("utf8").slice(0, 64_000).toLowerCase() : "",
              });
            }
          }
          for (const candidate of candidates) {
            const parsed = bodyByUid.get(candidate.uid);
            messages.push({
              from: candidate.from,
              subject: candidate.subject,
              text: parsed?.text ?? "",
              rawLower: parsed?.rawLower ?? "",
              date: candidate.date,
              messageId: candidate.messageId,
            });
          }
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
  const summary: ReplyCheckSummary = { checked_accounts: 0, replies_detected: 0, replies_forwarded: 0, bounces_detected: 0, errors: [] };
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
    const existingReply = asObject(existingSummary.reply_info);
    if (existingSummary.reply_info && existingReply.sentiment !== "ooo") continue;
    leadByEmail.set(lead.email.toLowerCase(), lead);
  }
  if (!leadByEmail.size) return summary;

  const forwardTarget = getReplyForwardTarget(client);
  const since = new Date(Date.now() - 7 * 86_400_000);
  const targetEmails = new Set(leadByEmail.keys());

  const inboxResults = await Promise.all(
    accounts.map(async (account) => {
      try {
        const messages = await fetchAccountMessages(account, since, targetEmails);
        return { account, messages, error: null as string | null };
      } catch (error) {
        return {
          account,
          messages: [] as Array<{ from: string; subject: string; text: string; rawLower: string; date: string; messageId: string }>,
          error: `${account.email}: ${error instanceof Error ? error.message : "IMAP check failed"}`,
        };
      }
    }),
  );

  for (const { account, messages, error } of inboxResults) {
    if (error) {
      summary.errors.push(error);
      continue;
    }
    summary.checked_accounts += 1;

    for (const msg of messages) {
      const isBounce = isBounceMessage(msg.from, msg.subject);

        if (isBounce) {
          const searchableBounce = `${msg.rawLower}\n${msg.text.toLowerCase()}`;
          for (const [email, lead] of leadByEmail.entries()) {
            if (searchableBounce.includes(email)) {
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

        const prevSummary = asObject(matchedLead.research_summary);
        const existingReply = asObject(prevSummary.reply_info);
        if (
          existingReply.sentiment === "ooo" &&
          typeof existingReply.replied_at === "string" &&
          new Date(msg.date).getTime() <= new Date(existingReply.replied_at).getTime() + 1_000
        ) {
          continue;
        }

        const triage = await callStructuredLLM({
          provider: "gemini",
          systemPrompt: `Classify this cold email reply into sentiment:
- positive: interested, asks questions, open to meeting or seeing info
- objection: declines politely, bad timing, already has vendor
- ooo: automated out-of-office / vacation responder
- unsubscribe: asks to stop emailing / remove from list
- neutral: unclear or generic acknowledgment
Also write a clean 1-2 sentence snippet summarizing the reply and a brief natural suggested_reply (empty for ooo/unsubscribe).`,
          userPrompt: `Subject: ${msg.subject}\nBody:\n${msg.text.slice(0, 1_500) || "(empty body)"}`,
          schema: ReplyTriageSchema,
          temperature: 0.2,
        }).catch(() => ({
          sentiment: "neutral" as const,
          snippet: msg.text.slice(0, 200) || msg.subject || "Reply received",
          suggested_reply: "",
        }));

        const replyInfo: Record<string, Json> = {
          replied_at: msg.date,
          sentiment: triage.sentiment,
          snippet: triage.snippet,
          full_text: msg.text,
          subject: msg.subject,
          ...(msg.messageId ? { message_id: msg.messageId } : {}),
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

          if (forwardTarget && forwardTarget.toLowerCase() !== account.email.toLowerCase()) {
            const leadName = [matchedLead.first_name, matchedLead.last_name].filter(Boolean).join(" ") || matchedLead.email;
            const forwardSubject = `[Reply · ${triage.sentiment.toUpperCase()}] ${matchedLead.company_name || leadName} — ${msg.subject || matchedLead.generated_subject || "Prospect reply"}`;
            const forwardBody = [
              `New reply received in ${client.name} (${client.company_name})`,
              ``,
              `Prospect: ${leadName} <${matchedLead.email}>`,
              matchedLead.job_title || matchedLead.company_name
                ? `Role / Company: ${[matchedLead.job_title, matchedLead.company_name].filter(Boolean).join(" · ")}`
                : null,
              `Sentiment: ${triage.sentiment.toUpperCase()}`,
              `Received in Inbox: ${account.email}`,
              `Reply Time: ${msg.date}`,
              ``,
              `--- AI Summary ---`,
              triage.snippet,
              ``,
              `--- Prospect Message ---`,
              msg.text || "(empty body)",
              triage.suggested_reply ? `\n--- AI Suggested Reply ---\n${triage.suggested_reply}` : null,
              matchedLead.generated_subject ? `\n--- Original Outreach ---\nSubject: ${matchedLead.generated_subject}\n${matchedLead.generated_email ?? ""}` : null,
              ``,
              `Tip: Reply-To is set to ${matchedLead.email}. You can reply directly or send from ${account.email} to stay in the original thread.`,
            ].filter((line): line is string => line !== null).join("\n");

            try {
              await sendViaMailbox(account, {
                to: forwardTarget,
                replyTo: matchedLead.email,
                subject: forwardSubject,
                text: forwardBody,
              });
              replyInfo.forwarded_to = forwardTarget;
              replyInfo.forwarded_at = new Date().toISOString();
              summary.replies_forwarded += 1;
            } catch (forwardErr) {
              summary.errors.push(`Forward to ${forwardTarget} failed: ${forwardErr instanceof Error ? forwardErr.message : "SMTP error"}`);
            }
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
    }

  return summary;
}
