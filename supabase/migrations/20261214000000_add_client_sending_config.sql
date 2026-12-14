alter table public.clients
  add column if not exists sending_config jsonb not null
  default '{"provider":"manual_export","auto_push_on_approve":false}'::jsonb;
