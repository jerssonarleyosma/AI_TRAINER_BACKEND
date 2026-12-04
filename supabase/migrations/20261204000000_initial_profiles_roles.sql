-- Baseline del SQL compartido por el usuario, no una migración para un remoto existente.
begin;

create table public.profiles (
  id uuid primary key,
  first_name text,
  last_name text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fk_profiles_users foreign key (id)
    references auth.users (id) on delete cascade
);

create table public.roles (
  id integer generated always as identity primary key,
  name varchar(50) not null unique,
  description text,
  created_at timestamptz not null default now()
);

insert into public.roles (name, description)
values ('admin', 'Administrador del sistema'), ('user', 'Usuario estándar');

create table public.user_roles (
  user_id uuid not null,
  role_id integer not null,
  assigned_at timestamptz not null default now(),
  constraint pk_user_roles primary key (user_id, role_id),
  constraint fk_user_roles_profiles foreign key (user_id)
    references public.profiles (id) on delete cascade,
  constraint fk_user_roles_roles foreign key (role_id)
    references public.roles (id) on delete restrict
);

create index idx_user_roles_role_id on public.user_roles (role_id);

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, first_name, last_name, avatar_url)
  values (
    new.id,
    new.raw_user_meta_data ->> 'given_name',
    new.raw_user_meta_data ->> 'family_name',
    new.raw_user_meta_data ->> 'avatar_url'
  );
  insert into public.user_roles (user_id, role_id)
  values (new.id, (select id from public.roles where name = 'user'));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.handle_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger on_profile_updated
  before update on public.profiles
  for each row execute function public.handle_updated_at();

alter table public.profiles enable row level security;
alter table public.roles enable row level security;
alter table public.user_roles enable row level security;

create policy users_read_own_profile on public.profiles
  for select to authenticated using (id = auth.uid());
create policy users_read_own_roles on public.user_roles
  for select to authenticated using (user_id = auth.uid());
create policy users_read_roles on public.roles
  for select to authenticated using (true);

revoke all on table public.profiles, public.roles, public.user_roles
  from public, anon, authenticated;
grant select on table public.profiles, public.roles, public.user_roles
  to authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.handle_updated_at() from public, anon, authenticated;

commit;
