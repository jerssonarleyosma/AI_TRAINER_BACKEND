-- SOLO para PostgreSQL temporal. Reproduce el DDL formativo recibido del usuario.
-- No aplicar al proyecto real. No simula pgvector ni prueba las integraciones vectoriales.
insert into public.roles(name) values ('asesor'), ('formador');
insert into auth.users(id, email) values
 ('00000000-0000-4000-8000-000000000101','formador@example.test'),
 ('00000000-0000-4000-8000-000000000102','asesor@example.test'),
 ('00000000-0000-4000-8000-000000000103','otro-formador@example.test'),
 ('00000000-0000-4000-8000-000000000104','admin@example.test'),
 ('00000000-0000-4000-8000-000000000105','otro-asesor@example.test');
insert into public.user_roles(user_id, role_id)
select u.id, r.id from auth.users u join public.roles r
on (right(u.id::text,3) in ('101','103') and r.name='formador')
or (right(u.id::text,3) in ('102','105') and r.name='asesor')
or (right(u.id::text,3)='104' and r.name='admin');

create table public.training_documents(
  id uuid primary key, title text not null, created_by uuid not null,
  status text not null
);
create table public.training_lessons(
  id uuid primary key, document_id uuid not null references public.training_documents on delete cascade
);
create table public.training_document_assignments(
  advisor_id uuid not null, document_id uuid not null references public.training_documents on delete cascade,
  primary key(advisor_id,document_id)
);
create table public.training_quizzes(
 id uuid primary key default gen_random_uuid(),
 document_id uuid not null references public.training_documents on delete cascade,
 lesson_id uuid references public.training_lessons on delete cascade,
 question text not null check(length(btrim(question)) between 1 and 2000),
 options jsonb not null,
 correct_index integer not null check(correct_index >= 0),
 explanation text not null,
 difficulty text not null check(difficulty in ('basico','intermedio','critico')),
 created_at timestamptz not null default now(),
 constraint training_quizzes_options_check check(
   jsonb_typeof(options)='array' and jsonb_array_length(options) between 2 and 8
 ),
 check(correct_index < jsonb_array_length(options))
);
create table public.training_quiz_submissions(
 advisor_id uuid not null references auth.users on delete cascade,
 quiz_id uuid not null references public.training_quizzes on delete cascade,
 selected_index integer not null check(selected_index >= 0),
 is_correct boolean not null, submitted_at timestamptz not null default now(),
 primary key(advisor_id,quiz_id)
);
alter table public.training_documents enable row level security;
alter table public.training_quizzes enable row level security;
alter table public.training_quiz_submissions enable row level security;
revoke all on public.training_quiz_submissions from anon,authenticated;
create function public.has_training_role(allowed_roles text[])
returns boolean language sql stable security definer set search_path=''
as $$select auth.uid() is not null and exists(
 select 1 from public.user_roles ur join public.roles r on r.id=ur.role_id
 where ur.user_id=auth.uid() and r.name=any(allowed_roles)
)$$;
create function public.training_document_assigned_to_current_user(target_document_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$select exists(select 1 from public.training_document_assignments
 where document_id=target_document_id and advisor_id=auth.uid())$$;
insert into public.training_documents values
 ('40000000-0000-4000-8000-000000000001','Curso de pruebas','00000000-0000-4000-8000-000000000101','published');
insert into public.training_document_assignments values
 ('00000000-0000-4000-8000-000000000102','40000000-0000-4000-8000-000000000001');
insert into public.training_quizzes(id,document_id,question,options,correct_index,explanation,difficulty)
select ('50000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
 '40000000-0000-4000-8000-000000000001','Pregunta '||n,'["A","B","C"]',0,'Explicación','basico'
from generate_series(1,4) n;
insert into public.training_quiz_submissions values
 ('00000000-0000-4000-8000-000000000102','50000000-0000-4000-8000-000000000001',0,true,now());
