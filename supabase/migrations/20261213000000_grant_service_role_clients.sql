-- The Next.js clients API uses the server-only service role for these operations.
-- Keep these grants off anon/authenticated; client data stays server-side.
grant usage on schema public to service_role;
grant select, insert, update on table public.clients to service_role;
