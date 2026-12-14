-- Grant full server-side service_role access across clients, leads, and suppression_list.
-- Keep these off anon/authenticated so all reads/writes stay gated behind Next.js server routes.
grant usage on schema public to service_role;
grant select, insert, update, delete on table public.clients to service_role;
grant select, insert, update, delete on table public.leads to service_role;
grant select, insert, update, delete on table public.suppression_list to service_role;
