-- Preparación local. Requiere autorización separada antes de aplicarse en remoto.
begin;

create table app_private.login_rate_limits (
  bucket_key text primary key check (bucket_key ~ '^[a-f0-9]{64}$'),
  attempts integer not null check (attempts between 1 and 10000),
  window_ends_at timestamptz not null
);

create index login_rate_limits_expiration_idx
  on app_private.login_rate_limits (window_ends_at);
alter table app_private.login_rate_limits enable row level security;
alter table app_private.login_rate_limits force row level security;
revoke all on app_private.login_rate_limits
  from public, anon, authenticated, service_role;
grant select, insert, update on app_private.login_rate_limits
  to backend_session_worker;
create policy login_rate_limits_worker on app_private.login_rate_limits
  for all to backend_session_worker using (true) with check (true);

commit;
