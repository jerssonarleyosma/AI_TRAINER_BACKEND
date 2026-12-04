-- Equivalente al ajuste que el usuario indica haber ejecutado manualmente.
-- No repetir contra ese proyecto sin verificar y reconciliar el historial.
begin;

create schema app_private;
revoke all on schema app_private from public, anon, authenticated, service_role;

-- ALTER conserva los OID y, por tanto, las referencias de los triggers.
alter function public.handle_new_user() set schema app_private;
alter function public.handle_updated_at() set schema app_private;
alter function app_private.handle_new_user() security definer;
alter function app_private.handle_new_user() set search_path = '';
alter function app_private.handle_updated_at() security invoker;
alter function app_private.handle_updated_at() set search_path = '';
revoke all on function app_private.handle_new_user()
  from public, anon, authenticated, service_role;
revoke all on function app_private.handle_updated_at()
  from public, anon, authenticated, service_role;

alter table public.profiles enable row level security;
alter table public.roles enable row level security;
alter table public.user_roles enable row level security;

revoke all on table public.profiles, public.roles, public.user_roles
  from public, anon, authenticated;
grant select on table public.profiles, public.roles, public.user_roles
  to authenticated;
grant update (first_name, last_name, avatar_url) on table public.profiles
  to authenticated;
revoke update (id, created_at, updated_at) on table public.profiles
  from public, anon, authenticated;

alter policy users_read_own_profile on public.profiles
  using (id = (select auth.uid()));
alter policy users_read_own_roles on public.user_roles
  using (user_id = (select auth.uid()));
create policy users_update_own_profile on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

commit;
