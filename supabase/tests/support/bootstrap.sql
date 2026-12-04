-- SOLO para PostgreSQL temporal del runner local. Nunca aplicar a Supabase.
-- Simula lo mínimo necesario; no implementa Auth ni verifica JWT.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;

create schema auth;
grant usage on schema auth, public to anon, authenticated, service_role;

-- Reproduce grants automáticos que pueden existir en proyectos Supabase.
alter default privileges for role postgres in schema public
  grant all on tables to anon, authenticated, service_role;

create table auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb not null default '{}'::jsonb
);

-- Solo la estructura usada para comprobar revocación; no implementa GoTrue.
create table auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade
);

create function auth.uid()
returns uuid
language sql
stable
set search_path = ''
as $$
  select (
    nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
  )::uuid;
$$;

grant execute on function auth.uid() to anon, authenticated, service_role;

-- Identidad anterior a la baseline: permite comprobar que el SQL original
-- NO incluye un backfill. No es un usuario real.
insert into auth.users (id, email, raw_user_meta_data)
values (
  '00000000-0000-4000-8000-000000000001',
  'existing@example.test',
  '{"role":"admin"}'::jsonb
);
