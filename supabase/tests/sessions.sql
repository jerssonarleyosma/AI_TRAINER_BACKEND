begin;
create schema session_test;
grant usage on schema session_test to anon, authenticated, backend_session_worker;

create function session_test.assert_true(actual boolean, description text)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if actual is distinct from true then raise exception 'FAIL: %', description; end if;
  raise notice 'PASS: %', description;
end;
$$;
create function session_test.expect_denied(statement text, description text)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  begin
    execute statement;
  exception when insufficient_privilege then
    raise notice 'PASS: %', description;
    return;
  end;
  raise exception 'FAIL: %', description;
end;
$$;
grant execute on all functions in schema session_test to anon, authenticated, backend_session_worker;

select session_test.assert_true(
  (select relrowsecurity and relforcerowsecurity from pg_class
    where oid = 'app_private.backend_sessions'::regclass),
  'Tabla de sesiones tiene RLS y FORCE RLS'
);
select session_test.assert_true(
  (select not (rolcanlogin or rolsuper or rolcreatedb or rolcreaterole or rolbypassrls)
    from pg_roles where rolname = 'backend_session_worker'),
  'Grupo técnico sin login ni privilegios elevados'
);

set local role anon;
select session_test.expect_denied('select * from app_private.backend_sessions', 'Anon no lee sesiones');
select session_test.expect_denied('delete from app_private.backend_sessions', 'Anon no elimina sesiones');
select session_test.expect_denied(
  $$select app_private.auth_session_exists(
    '00000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005')$$,
  'Anon no invoca el comprobador de sesiones'
);
reset role;
set local role authenticated;
select session_test.expect_denied('select * from app_private.backend_sessions', 'Authenticated no lee sesiones');
select session_test.expect_denied(
  $$insert into app_private.backend_sessions
    (id, secret_hash, user_id, provider_session_id, purpose, encrypted_tokens, expires_at)
    values (
      '20000000-0000-4000-8000-000000000005', repeat('a',64),
      '00000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005',
      'login', 'test-only-ciphertext', now() + interval '1 hour')$$,
  'Authenticated no inserta sesiones'
);
select session_test.expect_denied(
  'update app_private.backend_sessions set encrypted_tokens = null', 'Authenticated no edita sesiones'
);
select session_test.expect_denied('delete from app_private.backend_sessions', 'Authenticated no elimina sesiones');

reset role;
set local role backend_sessions_login;
select session_test.assert_true(
  app_private.auth_session_exists(
    '00000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005')
  and not app_private.auth_session_exists(
    '00000000-0000-4000-8000-000000000006', '10000000-0000-4000-8000-000000000005'),
  'Comprobador exige que la sesión pertenezca al usuario correcto'
);
select session_test.expect_denied('select * from auth.sessions', 'Cuenta técnica no lee auth.sessions directamente');
select session_test.expect_denied('select * from auth.users', 'Cuenta técnica no lee identidades Auth');
select session_test.expect_denied('select * from public.profiles', 'Cuenta técnica no lee perfiles');
select session_test.expect_denied('select * from public.roles', 'Cuenta técnica no lee catálogo de roles');
select session_test.expect_denied('select * from public.user_roles', 'Cuenta técnica no lee asignaciones');

insert into app_private.backend_sessions
  (id, secret_hash, user_id, provider_session_id, purpose, encrypted_tokens, expires_at)
values (
  '20000000-0000-4000-8000-000000000005', repeat('a',64),
  '00000000-0000-4000-8000-000000000005', '10000000-0000-4000-8000-000000000005',
  'login', 'test-only-ciphertext', now() + interval '1 hour'
);
select session_test.assert_true(
  (select count(*) = 1 from app_private.backend_sessions),
  'Cuenta técnica puede persistir sesiones respetando su política RLS'
);

rollback;
