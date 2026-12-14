alter table public.clients
  add column if not exists campaign_config jsonb not null default '{"is_active":false,"auto_research_on_upload":true,"timezone":"America/New_York","window_start":"09:00","window_end":"17:00","active_days":[1,2,3,4,5],"min_gap_minutes":4,"max_gap_minutes":9,"daily_limit":25,"auto_follow_up":true,"follow_up_days":3,"last_sent_at":null,"next_send_after":null}'::jsonb;

alter table public.leads
  add column if not exists sent_at timestamptz,
  add column if not exists follow_up_sent_at timestamptz,
  add column if not exists gmail_message_id text,
  add column if not exists send_lock_at timestamptz;

create index if not exists leads_campaign_queue_idx on public.leads (client_id, status, created_at);
create index if not exists leads_campaign_sent_at_idx on public.leads (client_id, sent_at) where sent_at is not null;
