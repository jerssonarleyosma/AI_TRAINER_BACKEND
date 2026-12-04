-- SOLO preparar localmente. Su aplicación remota requiere autorización.
begin;

create role backend_session_worker nologin nosuperuser nocreatedb nocreaterole
  noinherit nobypassrls;
grant usage on schema app_private to backend_session_worker;

create table app_private.backend_sessions (
  id uuid primary key,
  secret_hash text not null check (secret_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider_session_id uuid not null,
  purpose text not null check (purpose in ('login', 'recovery')),
  encrypted_tokens text,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint backend_sessions_ciphertext_size check (
    encrypted_tokens is null or octet_length(encrypted_tokens) <= 131072
  ),
  constraint backend_sessions_live_tokens check (
    revoked_at is not null or encrypted_tokens is not null
  ),
  constraint backend_sessions_expiration check (expires_at > created_at)
);

create index backend_sessions_user_id_idx on app_private.backend_sessions (user_id);
create index backend_sessions_expiration_idx on app_private.backend_sessions (expires_at);
alter table app_private.backend_sessions enable row level security;
alter table app_private.backend_sessions force row level security;
revoke all on app_private.backend_sessions from public, anon, authenticated, service_role;
grant select, insert, update, delete on app_private.backend_sessions to backend_session_worker;
create policy backend_sessions_worker on app_private.backend_sessions
  for all to backend_session_worker using (true) with check (true);

-- No FK a auth.sessions: signOut debe poder borrar su fila mientras el backend
-- mantiene bloqueada la suya, sin provocar un bloqueo por cascada.
create function app_private.auth_session_exists(target_user uuid, target_session uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from auth.sessions
    where user_id = target_user and id = target_session
  );
$$;
revoke all on function app_private.auth_session_exists(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function app_private.auth_session_exists(uuid, uuid)
  to backend_session_worker;

commit;
