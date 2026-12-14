import type { Client, Lead } from "@/lib/supabase/types";

export type ReplyAlertPayload = {
  client: Client;
  lead: Lead;
  sentiment: "positive" | "objection" | "ooo" | "unsubscribe" | "neutral";
  snippet: string;
  suggestedReply?: string;
};

/** Sends instant Slack/Discord webhook and/or Telegram notifications when a prospect replies. */
export async function sendReplyAlert({ client, lead, sentiment, snippet, suggestedReply }: ReplyAlertPayload) {
  if (sentiment === "ooo" || sentiment === "unsubscribe") return;

  const config = client.campaign_config;
  const webhookUrl = config?.alert_webhook_url?.trim() || process.env.ALERT_WEBHOOK_URL?.trim() || "";
  const telegramToken = config?.telegram_bot_token?.trim() || process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const telegramChatId = config?.telegram_chat_id?.trim() || process.env.TELEGRAM_CHAT_ID?.trim() || "";

  const leadName = [lead.first_name, lead.last_name].filter(Boolean).join(" ") || lead.email;
  const badge = sentiment === "positive" ? "HOT POSITIVE REPLY" : sentiment === "objection" ? "OBJECTION REPLY" : "NEW REPLY";
  const text = [
    `[${badge}] ${client.name} (${client.company_name})`,
    `Prospect: ${leadName} (${lead.email})${lead.company_name ? ` — ${lead.company_name}` : ""}`,
    `Message: "${snippet.slice(0, 350)}"`,
    suggestedReply ? `AI Suggested Reply: "${suggestedReply}"` : "",
  ].filter(Boolean).join("\n");

  const tasks: Promise<unknown>[] = [];

  if (webhookUrl && /^https:\/\//i.test(webhookUrl)) {
    tasks.push(
      fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, content: text }),
        signal: AbortSignal.timeout(8_000),
      }).catch((err) => console.warn("[Alerts] Webhook failed:", err)),
    );
  }

  if (telegramToken && telegramChatId) {
    const tgUrl = `https://api.telegram.org/bot${encodeURIComponent(telegramToken)}/sendMessage`;
    tasks.push(
      fetch(tgUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: telegramChatId, text }),
        signal: AbortSignal.timeout(8_000),
      }).catch((err) => console.warn("[Alerts] Telegram alert failed:", err)),
    );
  }

  if (tasks.length) await Promise.allSettled(tasks);
}
