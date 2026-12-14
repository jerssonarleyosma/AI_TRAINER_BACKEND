-- SOLO cluster local del runner con pgvector real. Nunca ejecutar en Supabase.
create schema extensions;
create extension vector with schema extensions;
update app_private.exam_settings set enabled=false, integrations_ready=false;
alter table public.training_documents
  add column error_message text,
  add column description text,
  add column campaign text not null default 'pruebas',
  add column file_name text not null default 'manual.txt',
  add column mime_type text not null default 'text/plain',
  add column file_size integer not null default 300,
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now();
alter table public.training_lessons
  alter column id set default gen_random_uuid(),
  add column lesson_order integer,
  add column title text, add column summary text, add column mentor_script text,
  add column key_points jsonb, add column critical_errors jsonb,
  add column checkpoint_question jsonb, add column estimated_minutes integer,
  add column created_at timestamptz not null default now();
create table public.document_chunks(
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.training_documents on delete cascade,
  chunk_index integer, section_title text, content text,
  embedding extensions.vector(1536), metadata jsonb
);
alter table public.document_chunks enable row level security;
revoke all on public.document_chunks from anon;

-- Las reglas de rol/asignación replican el SQL recibido. Campos de presentación
-- reducidos para probar la fachada, sin afirmar una baseline completa del negocio.
create function public.match_document_chunks(
 query_embedding extensions.vector, match_count integer, filter_document_id uuid
)
returns table(id uuid,document_id uuid,chunk_index integer,section_title text,
 content text,metadata jsonb,similarity real)
language plpgsql stable security definer set search_path=''
as $$
declare can_manage boolean;
begin
 can_manage:=public.has_training_role(array['admin','formador']);
 if not can_manage and not public.has_training_role(array['asesor']) then
   raise exception using errcode='42501',message='Acceso denegado';
 end if;
 return query select c.id,c.document_id,c.chunk_index,c.section_title,c.content,c.metadata,
   (1-(c.embedding <=> query_embedding))::real
 from public.document_chunks c join public.training_documents d on d.id=c.document_id
 where (filter_document_id is null or c.document_id=filter_document_id)
   and (can_manage or (d.status='published' and exists(
     select 1 from public.training_document_assignments a
     where a.document_id=d.id and a.advisor_id=auth.uid()
   )))
 order by c.embedding <=> query_embedding
 limit least(greatest(coalesce(match_count,1),1),50);
end;
$$;
create function public.training_get_curriculum(target_document_id uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare can_manage boolean;
begin
 can_manage:=public.has_training_role(array['admin','formador']);
 if not exists(select 1 from public.training_documents d where d.id=target_document_id
   and (can_manage or(d.status='published' and public.has_training_role(array['asesor'])
   and public.training_document_assigned_to_current_user(d.id)))) then
   raise exception using errcode='P0002',message='Material no encontrado';
 end if;
 return jsonb_build_object('document',jsonb_build_object('id',target_document_id),
   'quizzes',coalesce((select jsonb_agg(jsonb_build_object(
     'id',q.id,'lessonId',q.lesson_id,'question',q.question,'options',q.options,
     'difficulty',q.difficulty,'createdAt',q.created_at
   ) || case when can_manage then jsonb_build_object(
     'correctIndex',q.correct_index,'explanation',q.explanation
   ) else '{}'::jsonb end order by q.created_at,q.id)
   from public.training_quizzes q where q.document_id=target_document_id),'[]'));
end;
$$;
create function public.training_submit_quiz(target_quiz_id uuid, selected_index integer)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare q public.training_quizzes; correct boolean;
begin
 select * into q from public.training_quizzes where id=target_quiz_id;
 if not found then raise exception using errcode='P0002',message='No encontrado'; end if;
 perform public.training_get_curriculum(q.document_id);
 if selected_index is null or selected_index<0 or selected_index>=jsonb_array_length(q.options) then
   raise exception using errcode='22023',message='Inválido';
 end if;
 correct:=selected_index=q.correct_index;
 if public.has_training_role(array['asesor']) then
   insert into public.training_quiz_submissions(advisor_id,quiz_id,selected_index,is_correct)
   values(auth.uid(),q.id,selected_index,correct)
   on conflict(advisor_id,quiz_id) do update set
     selected_index=excluded.selected_index,is_correct=excluded.is_correct,submitted_at=now();
 end if;
 return jsonb_build_object('is_correct',correct,'correct_index',q.correct_index,'explanation',q.explanation);
end;
$$;
create function public.training_submit_checkpoint(target_lesson_id uuid,selected_index integer)
returns jsonb language plpgsql security definer set search_path=''
as $$
begin
 return jsonb_build_object('is_correct',true,'correct_index',0,
   'expected_answer','Fixture local','feedback','Fixture local');
end;
$$;
create function public.training_replace_ingestion(
 target_document_id uuid,input_chunks jsonb,input_lessons jsonb,input_quizzes jsonb
)
returns void language plpgsql security definer set search_path=''
as $$
begin
 if not public.has_training_role(array['admin','formador']) then
   raise exception using errcode='42501',message='Acceso denegado';
 end if;
 -- Implementación mínima solo para comprobar delegación/argumentos con disabled.
 if input_quizzes <> '[]' then raise exception 'Unexpected legacy payload'; end if;
end;
$$;

insert into public.training_quizzes(id,document_id,question,options,correct_index,explanation,difficulty)
values ('70000000-0000-4000-8000-000000000001',
 '40000000-0000-4000-8000-000000000001','Legacy','["A","B"]',0,'Explicación','basico');
