begin;

insert into public.roles (name, description)
values
  ('formador', 'Gestiona materiales y acompaña el aprendizaje'),
  ('asesor', 'Acompaña a las personas y realiza seguimiento')
on conflict (name) do nothing;

create function public.admin_role_user_counts()
returns table (role_name text, user_count bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1
    from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    where ur.user_id = auth.uid()
      and r.name = 'admin'
  ) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;

  return query
  select requested.role_name, count(ur.user_id)
  from unnest(array['admin', 'formador', 'asesor']::text[])
    as requested(role_name)
  left join public.roles r on r.name = requested.role_name
  left join public.user_roles ur on ur.role_id = r.id
  group by requested.role_name
  order by case requested.role_name
    when 'admin' then 1
    when 'formador' then 2
    else 3
  end;
end;
$$;

create function public.admin_role_users(target_role text)
returns table (
  user_id uuid,
  first_name text,
  last_name text,
  avatar_url text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1
    from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    where ur.user_id = auth.uid()
      and r.name = 'admin'
  ) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;

  if target_role is null
     or target_role not in ('admin', 'formador', 'asesor') then
    raise exception using errcode = '22023', message = 'Rol no válido';
  end if;

  return query
  select p.id, p.first_name, p.last_name, p.avatar_url
  from public.user_roles ur
  join public.roles r on r.id = ur.role_id
  join public.profiles p on p.id = ur.user_id
  where r.name = target_role
  order by lower(concat_ws(' ', p.first_name, p.last_name)), p.id;
end;
$$;

revoke all on function public.admin_role_user_counts()
  from public, anon, authenticated, service_role;
revoke all on function public.admin_role_users(text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_role_user_counts() to authenticated;
grant execute on function public.admin_role_users(text) to authenticated;

commit;
