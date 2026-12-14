begin;

create function public.admin_user_count()
returns bigint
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

  return (select count(*) from public.profiles);
end;
$$;

revoke all on function public.admin_user_count()
  from public, anon, authenticated, service_role;
grant execute on function public.admin_user_count() to authenticated;

commit;
