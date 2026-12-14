alter table public.leads
  add column if not exists follow_up_body text;

create table if not exists public.suppression_list (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('email', 'domain')),
  value text not null,
  created_at timestamptz not null default now(),
  constraint suppression_list_type_value_unique unique (type, value)
);

create index if not exists suppression_list_value_idx on public.suppression_list (value);
alter table public.suppression_list enable row level security;
