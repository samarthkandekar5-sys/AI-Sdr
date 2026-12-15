export type LeadStatus = "pending" | "processing" | "researching" | "researched" | "ready_for_review" | "insufficient_data" | "approved" | "rejected" | "sent" | "failed";
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json | undefined };

export type Client = {
  id: string;
  name: string;
  company_name: string;
  sender_name: string;
  offer_description: string;
  icp_pain_points: string;
  case_studies: string | null;
  tone_guidelines: string | null;
  sending_config: SendingConfig;
  campaign_config: CampaignConfig;
  created_at: string;
  updated_at?: string;
};

export type CampaignConfig = {
  is_active: boolean;
  auto_research_on_upload: boolean;
  timezone: string;
  window_start: string;
  window_end: string;
  active_days: number[];
  min_gap_minutes: number;
  max_gap_minutes: number;
  daily_limit: number;
  auto_follow_up: boolean;
  follow_up_days: number;
  touch3_days?: number;
  touch4_days?: number;
  alert_webhook_url?: string;
  telegram_bot_token?: string;
  telegram_bot_configured?: boolean;
  telegram_chat_id?: string;
  reply_forward_email?: string;
  portal_token?: string;
  last_sent_at: string | null;
  next_send_after: string | null;
  last_reply_sync_at?: string | null;
  last_cloud_cron_at?: string | null;
  last_cloud_cron_source?: string | null;
  paused_reason?: string | null;
  drip_lock_until?: string | null;
};

export const DEFAULT_CAMPAIGN_CONFIG: CampaignConfig = {
  is_active: false, auto_research_on_upload: true, timezone: "America/New_York",
  window_start: "09:00", window_end: "17:00", active_days: [1, 2, 3, 4, 5],
  min_gap_minutes: 4, max_gap_minutes: 9, daily_limit: 100, auto_follow_up: true,
  follow_up_days: 3, touch3_days: 7, touch4_days: 14, reply_forward_email: "contact@samarthkandekar.me", last_sent_at: null, next_send_after: null,
};

export type SendingConfig = {
  provider: "manual_export" | "instantly" | "smartlead" | "webhook" | "gmail" | "smtp";
  api_key?: string;
  campaign_id?: string;
  webhook_url?: string;
  auto_push_on_approve: boolean;
  api_key_configured?: boolean;
  accounts?: GmailAccount[];
  active_account_id?: string;
};

export type GmailAccount = {
  id: string;
  name: string;
  email: string;
  app_password: string;
  verified_at: string;
  app_password_configured?: boolean;
  account_type?: "gmail" | "smtp";
  smtp_host?: string;
  smtp_port?: number;
  smtp_secure?: boolean;
  smtp_username?: string;
  imap_host?: string;
  imap_port?: number;
  imap_secure?: boolean;
  daily_limit?: number;
  sent_today_date?: string;
  sent_today_count?: number;
  total_sent_count?: number;
};

export type SendingAccount = GmailAccount;

export type Lead = {
  id: string;
  client_id: string;
  first_name: string | null;
  last_name: string | null;
  email: string;
  job_title: string | null;
  company_name: string | null;
  company_domain: string | null;
  linkedin_url: string | null;
  status: LeadStatus;
  research_summary: Json | null;
  source_urls: string[];
  confidence_score: number | null;
  generated_subject: string | null;
  generated_email: string | null;
  follow_up_body: string | null;
  sent_at: string | null;
  follow_up_sent_at: string | null;
  gmail_message_id: string | null;
  send_lock_at: string | null;
  word_count: number | null;
  rejection_reason: string | null;
  created_at: string;
  updated_at: string;
};
export type SuppressionEntry = { id: string; type: "email" | "domain"; value: string; created_at: string };

type ClientInsert = Omit<Client, "id" | "created_at" | "updated_at" | "sending_config" | "campaign_config"> & Partial<Pick<Client, "id" | "created_at" | "updated_at" | "campaign_config">> & { sending_config?: SendingConfig };
type LeadInsert = Pick<Lead, "client_id" | "email" | "status"> & Partial<Omit<Lead, "id" | "client_id" | "email" | "status" | "created_at" | "updated_at">> & Partial<Pick<Lead, "id" | "created_at" | "updated_at">>;
type SuppressionInsert = Pick<SuppressionEntry, "type" | "value"> & Partial<Pick<SuppressionEntry, "id" | "created_at">>;

export interface Database {
  public: {
    Tables: {
      clients: { Row: Client; Insert: ClientInsert; Update: Partial<ClientInsert>; Relationships: [] };
      leads: { Row: Lead; Insert: LeadInsert; Update: Partial<LeadInsert>; Relationships: [] };
      suppression_list: { Row: SuppressionEntry; Insert: SuppressionInsert; Update: Partial<SuppressionInsert>; Relationships: [] };
    };
    Views: { [_ in never]: never };
    Functions: { [_ in never]: never };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
}
