-- Idempotent full schema alignment for clients, leads, and suppression_list.

alter table public.clients
  add column if not exists sending_config jsonb not null default '{"provider":"manual_export","auto_push_on_approve":false}'::jsonb,
  add column if not exists campaign_config jsonb not null default '{"is_active":false,"auto_research_on_upload":true,"timezone":"America/New_York","window_start":"09:00","window_end":"17:00","active_days":[1,2,3,4,5],"min_gap_minutes":4,"max_gap_minutes":9,"daily_limit":25,"auto_follow_up":true,"follow_up_days":3,"last_sent_at":null,"next_send_after":null}'::jsonb;

alter table public.leads
  add column if not exists follow_up_body text,
  add column if not exists sent_at timestamptz,
  add column if not exists follow_up_sent_at timestamptz,
  add column if not exists gmail_message_id text,
  add column if not exists send_lock_at timestamptz;

create index if not exists leads_campaign_queue_idx on public.leads (client_id, status, created_at);
create index if not exists leads_campaign_sent_at_idx on public.leads (client_id, sent_at) where sent_at is not null;

create table if not exists public.suppression_list (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('email', 'domain')),
  value text not null,
  created_at timestamptz not null default now(),
  constraint suppression_list_type_value_unique unique (type, value)
);

alter table public.suppression_list
  add column if not exists type text,
  add column if not exists value text,
  add column if not exists created_at timestamptz not null default now();

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='suppression_list' and column_name='email_or_domain') then
    execute 'update public.suppression_list set value = lower(trim(email_or_domain)), type = case when email_or_domain like ''%@%'' then ''email'' else ''domain'' end where (value is null or type is null) and email_or_domain is not null';
    execute 'alter table public.suppression_list alter column email_or_domain drop not null';
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='suppression_list' and column_name='email') then
    execute 'update public.suppression_list set value = lower(trim(email)), type = ''email'' where (value is null or type is null) and email is not null';
    execute 'alter table public.suppression_list alter column email drop not null';
  end if;
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='suppression_list' and column_name='domain') then
    execute 'update public.suppression_list set value = lower(trim(domain)), type = ''domain'' where (value is null or type is null) and domain is not null';
    execute 'alter table public.suppression_list alter column domain drop not null';
  end if;
end $$;

create unique index if not exists suppression_list_type_value_unique_idx on public.suppression_list (type, value);
create index if not exists suppression_list_value_idx on public.suppression_list (value);
alter table public.suppression_list enable row level security;

grant usage on schema public to service_role;
grant select, insert, update, delete on table public.clients to service_role;
grant select, insert, update, delete on table public.leads to service_role;
grant select, insert, update, delete on table public.suppression_list to service_role;
