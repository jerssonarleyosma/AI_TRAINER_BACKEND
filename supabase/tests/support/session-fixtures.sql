-- EXCLUSIVO del cluster temporal: sin contraseña, accesible solo por su socket
-- privado con auth trust. Nunca ejecutar este archivo en Supabase remoto.
create role backend_sessions_login login nosuperuser nocreatedb nocreaterole
  inherit nobypassrls;
grant backend_session_worker to backend_sessions_login;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000005', 'session@example.test'),
  ('00000000-0000-4000-8000-000000000006', 'other-session@example.test');
insert into auth.sessions (id, user_id) values
  ('10000000-0000-4000-8000-000000000005', '00000000-0000-4000-8000-000000000005'),
  ('10000000-0000-4000-8000-000000000006', '00000000-0000-4000-8000-000000000006');
