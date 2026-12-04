-- Solo base LOCAL desechable. La suite no contacta Supabase ni verifica JWT.
begin;

create schema schema_test;
grant usage on schema schema_test to anon, authenticated;

create function schema_test.assert_true(actual boolean, description text)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if actual is distinct from true then raise exception 'FAIL: %', description; end if;
  raise notice 'PASS: %', description;
end;
$$;

create function schema_test.expect_error(statement text, expected_state text, description text)
returns void language plpgsql security invoker set search_path = ''
as $$
declare actual_state text;
begin
  begin
    execute statement;
  exception when others then
    get stacked diagnostics actual_state = returned_sqlstate;
  end;
  if actual_state is distinct from expected_state then
    raise exception 'FAIL: % (esperado %, recibido %)', description, expected_state, actual_state;
  end if;
  raise notice 'PASS: %', description;
end;
$$;

grant execute on all functions in schema schema_test to anon, authenticated;

select schema_test.assert_true(
  (select count(*) = 3 and bool_and(relrowsecurity) from pg_class
    where oid in ('public.profiles'::regclass, 'public.roles'::regclass, 'public.user_roles'::regclass)),
  'RLS habilitada en las tres tablas'
);
select schema_test.assert_true(
  (select array_agg(name::text order by name) = array['admin', 'user'] from public.roles),
  'Catálogo inicial contiene admin y user'
);
select schema_test.assert_true(
  not has_table_privilege('authenticated', 'public.profiles', 'UPDATE')
    and has_column_privilege('authenticated', 'public.profiles', 'first_name', 'UPDATE')
    and has_column_privilege('authenticated', 'public.profiles', 'last_name', 'UPDATE')
    and has_column_privilege('authenticated', 'public.profiles', 'avatar_url', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.profiles', 'id', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.profiles', 'created_at', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.profiles', 'updated_at', 'UPDATE'),
  'Grants de actualización limitados a los tres campos de presentación'
);
select schema_test.assert_true(
  to_regprocedure('public.handle_new_user()') is null
    and to_regprocedure('public.handle_updated_at()') is null
    and to_regprocedure('app_private.handle_new_user()') is not null
    and to_regprocedure('app_private.handle_updated_at()') is not null,
  'Funciones movidas a esquema interno, sin duplicados públicos'
);
select schema_test.assert_true(
  (select prosecdef and proconfig @> array['search_path=""'] from pg_proc
    where oid = 'app_private.handle_new_user()'::regprocedure)
    and (select not prosecdef and proconfig @> array['search_path=""'] from pg_proc
      where oid = 'app_private.handle_updated_at()'::regprocedure),
  'Modo de seguridad y search_path correctos en ambas funciones'
);
select schema_test.assert_true(
  (select count(*) = 2 and bool_and(tgenabled = 'O') from pg_trigger
    where (tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_created'
      and tgfoid = 'app_private.handle_new_user()'::regprocedure)
    or (tgrelid = 'public.profiles'::regclass and tgname = 'on_profile_updated'
      and tgfoid = 'app_private.handle_updated_at()'::regprocedure)),
  'Triggers conservan sus referencias al mover funciones'
);
select schema_test.assert_true(
  not has_schema_privilege('authenticated', 'app_private', 'USAGE')
    and not has_function_privilege('authenticated', 'app_private.handle_new_user()', 'EXECUTE')
    and not has_function_privilege('anon', 'app_private.handle_new_user()', 'EXECUTE'),
  'Clientes no pueden acceder a la función privilegiada'
);
select schema_test.assert_true(
  not exists (select from public.profiles where id = '00000000-0000-4000-8000-000000000001'),
  'La baseline original no incluye backfill de identidades anteriores'
);

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-000000000002', 'owner@example.test',
   '{"role":"admin","given_name":"Owner","family_name":"Example","avatar_url":"https://example.test/avatar.png"}'),
  ('00000000-0000-4000-8000-000000000003', 'other@example.test', '{}'),
  ('00000000-0000-4000-8000-000000000004', 'admin@example.test', '{}');

select schema_test.assert_true(
  (select first_name = 'Owner' and last_name = 'Example'
    and avatar_url = 'https://example.test/avatar.png' from public.profiles
    where id = '00000000-0000-4000-8000-000000000002'),
  'Trigger copia metadata de presentación como en el esquema compartido'
);
select schema_test.assert_true(
  (select count(*) = 1 and bool_and(r.name = 'user')
    from public.user_roles ur join public.roles r on r.id = ur.role_id
    where ur.user_id = '00000000-0000-4000-8000-000000000002'),
  'Registro recibe solo user aunque la metadata solicite admin'
);

-- Asignación de prueba como propietario SQL, nunca mediante la API de clientes.
insert into public.user_roles (user_id, role_id)
select '00000000-0000-4000-8000-000000000004', id from public.roles where name = 'admin';
select schema_test.assert_true(
  (select count(*) = 2 from public.user_roles
    where user_id = '00000000-0000-4000-8000-000000000004'),
  'Se conserva la cardinalidad original de múltiples roles'
);

select schema_test.expect_error(
  $$insert into public.profiles (id) values ('00000000-0000-4000-8000-000000000099')$$,
  '23503', 'No se puede crear un perfil sin auth.users'
);
select schema_test.expect_error(
  $$insert into public.user_roles (user_id, role_id)
    select '00000000-0000-4000-8000-000000000002', id from public.roles where name = 'user'$$,
  '23505', 'La PK compuesta impide asignaciones duplicadas'
);
select schema_test.expect_error(
  $$insert into public.user_roles (user_id, role_id)
    select '00000000-0000-4000-8000-000000000099', id from public.roles where name = 'user'$$,
  '23503', 'Asignar un rol requiere un perfil existente'
);
select schema_test.expect_error(
  $$insert into public.user_roles (user_id, role_id)
    values ('00000000-0000-4000-8000-000000000002', -1)$$,
  '23503', 'Asignar un rol requiere un rol existente'
);
select schema_test.expect_error(
  $$insert into public.roles (name) values ('user')$$,
  '23505', 'Los nombres de roles son únicos'
);
select schema_test.expect_error(
  $$delete from public.roles where name = 'user'$$,
  '23503', 'No se puede borrar un rol que tiene asignaciones'
);

-- Fallo de configuración simulado: no debe dejar identidad/perfil a medias.
update public.roles set name = 'missing_user_test' where name = 'user';
select schema_test.expect_error(
  $$insert into auth.users (id, email)
    values ('00000000-0000-4000-8000-000000000098', 'rollback@example.test')$$,
  '23502', 'El alta falla de forma cerrada si falta el rol user'
);
select schema_test.assert_true(
  not exists (select from auth.users where id = '00000000-0000-4000-8000-000000000098')
    and not exists (select from public.profiles where id = '00000000-0000-4000-8000-000000000098')
    and not exists (select from public.user_roles where user_id = '00000000-0000-4000-8000-000000000098'),
  'El fallo del trigger revierte identidad, perfil y asignación'
);
update public.roles set name = 'user' where name = 'missing_user_test';

set local role anon;
select schema_test.expect_error('select * from public.profiles', '42501', 'Anon no lee perfiles');
select schema_test.expect_error('select * from public.roles', '42501', 'Anon no lee catálogo de roles');
select schema_test.expect_error('select * from public.user_roles', '42501', 'Anon no lee asignaciones');
select schema_test.expect_error(
  $$insert into public.profiles (id) values ('00000000-0000-4000-8000-000000000099')$$,
  '42501', 'Anon no inserta perfiles'
);
select schema_test.expect_error(
  $$update public.profiles set first_name = 'Anon'$$, '42501', 'Anon no edita perfiles'
);
select schema_test.expect_error('delete from public.profiles', '42501', 'Anon no elimina perfiles');
select schema_test.expect_error(
  $$insert into public.roles (name) values ('forged')$$, '42501', 'Anon no inserta roles'
);
select schema_test.expect_error(
  $$update public.roles set description = 'forged'$$, '42501', 'Anon no edita roles'
);
select schema_test.expect_error('delete from public.roles', '42501', 'Anon no elimina roles');
select schema_test.expect_error(
  $$insert into public.user_roles (user_id, role_id)
    values ('00000000-0000-4000-8000-000000000002', 1)$$,
  '42501', 'Anon no asigna roles'
);
select schema_test.expect_error(
  'update public.user_roles set assigned_at = now()', '42501', 'Anon no modifica asignaciones'
);
select schema_test.expect_error('delete from public.user_roles', '42501', 'Anon no elimina asignaciones');

reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{}', true);
select schema_test.assert_true(
  (select count(*) = 0 from public.profiles) and (select count(*) = 0 from public.user_roles),
  'Sin sub no se ven perfiles ni asignaciones'
);
with changed as (update public.profiles set first_name = 'No identity' returning id)
select schema_test.assert_true(count(*) = 0, 'Sin sub no se pueden editar perfiles') from changed;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000002","role":"authenticated","user_metadata":{"role":"admin"}}', true);
select schema_test.assert_true(
  (select count(*) = 1 from public.profiles),
  'Solo se ve el perfil propio, sin recursión RLS'
);
select schema_test.assert_true(
  (select count(*) = 1 and bool_and(r.name = 'user')
    from public.user_roles ur join public.roles r on r.id = ur.role_id),
  'Solo se ven roles propios y se ignora metadata administrativa'
);
select schema_test.assert_true(
  (select count(*) = 2 from public.roles),
  'Usuarios autenticados pueden leer el catálogo de roles'
);
with changed as (
  update public.profiles
  set first_name = 'Updated', last_name = 'Owner', avatar_url = 'https://example.test/new.png'
  where id = '00000000-0000-4000-8000-000000000002'
  returning first_name, last_name, avatar_url, created_at, updated_at
)
select schema_test.assert_true(
  count(*) = 1 and bool_and(first_name = 'Updated' and last_name = 'Owner'
    and avatar_url = 'https://example.test/new.png' and updated_at >= created_at),
  'Usuario edita sus tres campos de presentación y el trigger mantiene timestamp'
) from changed;
with changed as (
  update public.profiles set first_name = 'Stolen'
  where id = '00000000-0000-4000-8000-000000000003' returning id
)
select schema_test.assert_true(count(*) = 0, 'RLS impide editar el perfil ajeno') from changed;

select schema_test.expect_error(
  $$update public.profiles set id = '00000000-0000-4000-8000-000000000003'$$,
  '42501', 'No se puede cambiar UUID del perfil'
);
select schema_test.expect_error(
  'update public.profiles set created_at = now()', '42501', 'No se puede editar created_at'
);
select schema_test.expect_error(
  'update public.profiles set updated_at = now()', '42501', 'No se puede editar updated_at directamente'
);
select schema_test.expect_error(
  $$insert into public.profiles (id) values ('00000000-0000-4000-8000-000000000002')$$,
  '42501', 'Authenticated no inserta perfiles'
);
select schema_test.expect_error('delete from public.profiles', '42501', 'Authenticated no elimina perfiles');
select schema_test.expect_error('truncate public.profiles', '42501', 'No se conserva TRUNCATE automático');
select schema_test.expect_error(
  $$insert into public.roles (name) values ('superadmin')$$,
  '42501', 'Authenticated no crea roles'
);
select schema_test.expect_error(
  $$update public.roles set name = 'admin' where name = 'user'$$,
  '42501', 'Authenticated no modifica roles'
);
select schema_test.expect_error('delete from public.roles', '42501', 'Authenticated no borra roles');
select schema_test.expect_error(
  $$insert into public.user_roles (user_id, role_id)
    select '00000000-0000-4000-8000-000000000002', id from public.roles where name = 'admin'$$,
  '42501', 'Authenticated no puede asignarse admin'
);
select schema_test.expect_error(
  'update public.user_roles set role_id = role_id', '42501', 'Authenticated no cambia asignaciones'
);
select schema_test.expect_error(
  'delete from public.user_roles', '42501', 'Authenticated no elimina asignaciones'
);
select schema_test.expect_error(
  'select app_private.handle_new_user()', '42501', 'Función privilegiada no invocable por clientes'
);

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select schema_test.assert_true(
  (select first_name is null from public.profiles),
  'La escritura ajena denegada dejó el perfil intacto'
);

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
select schema_test.assert_true(
  (select count(*) = 1 from public.profiles) and (select count(*) = 2 from public.user_roles),
  'Admin ve su perfil y sus dos asignaciones, no perfiles ajenos'
);
select schema_test.expect_error(
  'delete from public.user_roles', '42501', 'Admin de aplicación no tiene privilegios SQL extra'
);

reset role;
delete from auth.users where id = '00000000-0000-4000-8000-000000000003';
select schema_test.assert_true(
  not exists (select from public.profiles where id = '00000000-0000-4000-8000-000000000003')
    and not exists (select from public.user_roles where user_id = '00000000-0000-4000-8000-000000000003'),
  'Eliminar identidad elimina perfil y asignaciones en cascada'
);

rollback;
