import { z } from "zod";

const GmailAccountSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  app_password: z.string().optional().default(""),
  verified_at: z.string(),
  app_password_configured: z.boolean().optional(),
  account_type: z.enum(["gmail", "smtp"]).optional(),
  smtp_host: z.string().optional(),
  smtp_port: z.number().int().min(1).max(65535).optional(),
  smtp_secure: z.boolean().optional(),
  smtp_username: z.string().optional(),
  imap_host: z.string().optional(),
  imap_port: z.number().int().min(1).max(65535).optional(),
  imap_secure: z.boolean().optional(),
  daily_limit: z.number().int().min(1).max(500).optional(),
  sent_today_date: z.string().optional(),
  sent_today_count: z.number().int().min(0).optional(),
  total_sent_count: z.number().int().min(0).optional(),
});

export const SendingConfigSchema = z.object({
  provider: z.enum(["manual_export", "instantly", "smartlead", "webhook", "gmail", "smtp"]).default("manual_export"),
  api_key: z.string().optional().default(""),
  campaign_id: z.string().optional().default(""),
  webhook_url: z.string().optional().default(""),
  auto_push_on_approve: z.boolean().optional(),
  accounts: z.array(GmailAccountSchema).optional(),
  active_account_id: z.string().optional(),
}).transform((config) => ({
  ...config,
  auto_push_on_approve: config.auto_push_on_approve ?? config.provider !== "manual_export",
}));
