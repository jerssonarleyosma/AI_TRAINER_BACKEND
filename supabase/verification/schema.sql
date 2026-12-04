-- SOLO LECTURA. Ejecutar manualmente en el proyecto autorizado y compartir
-- resultados para revisar; no verifica JWT ni marca migraciones como aplicadas.
begin read only;

select c.relname as table_name, c.relrowsecurity as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relname in ('profiles', 'roles', 'user_roles')
  and c.relkind = 'r'
order by c.relname;

select table_ns.nspname as table_schema, tbl.relname as table_name,
  t.tgname as trigger_name, t.tgenabled as enabled,
  fn_ns.nspname as function_schema, fn.proname as function_name,
  fn.prosecdef as security_definer, fn.proconfig as configuration
from pg_trigger t
join pg_class tbl on tbl.oid = t.tgrelid
join pg_namespace table_ns on table_ns.oid = tbl.relnamespace
join pg_proc fn on fn.oid = t.tgfoid
join pg_namespace fn_ns on fn_ns.oid = fn.pronamespace
where not t.tgisinternal
  and ((table_ns.nspname = 'auth' and tbl.relname = 'users')
    or (table_ns.nspname = 'public' and tbl.relname = 'profiles'))
order by table_schema, table_name, trigger_name;

select tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public' and tablename in ('profiles', 'roles', 'user_roles')
order by tablename, policyname;

select column_name,
  has_column_privilege('authenticated', 'public.profiles', column_name, 'UPDATE') as can_update
from information_schema.columns
where table_schema = 'public' and table_name = 'profiles'
order by ordinal_position;

select grantee, table_name, privilege_type
from information_schema.table_privileges
where table_schema = 'public' and table_name in ('profiles', 'roles', 'user_roles')
  and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role')
order by table_name, grantee, privilege_type;

commit;
