-- Fase adicional, MANUAL, después de los dos parches de exámenes.
-- Preparación local: NO ejecutar sin revisión y aprobación del entorno destino.
-- No habilita flags, no regenera contenido ni migra respuestas existentes.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
begin
  if to_regprocedure('public.training_exam_start(uuid)') is null
    or to_regprocedure('app_private.legacy_training_get_curriculum(uuid)') is null
    or to_regprocedure('public.training_get_curriculum(uuid)') is null
  then raise exception 'Faltan los dos parches previos de exámenes; detener'; end if;
  if to_regprocedure('app_private.exam_curriculum_before_checkpoints(uuid)') is not null
  then raise exception 'Este parche ya fue aplicado; no repetir'; end if;
end;
$$;

-- La configuración tiene vida de banco; los snapshots no dependen de ella.
create table app_private.exam_checkpoint_settings (
  lesson_id uuid primary key references public.training_lessons(id) on delete cascade,
  duration_seconds integer not null check (duration_seconds between 15 and 3600)
);
alter table app_private.exam_checkpoint_settings enable row level security;
revoke all on app_private.exam_checkpoint_settings
  from public, anon, authenticated, service_role, backend_session_worker;
alter table app_private.exam_questions
  add column source_lesson_id uuid references public.training_lessons(id) on delete set null;

create function app_private.exam_checkpoint_definition(
  checkpoint jsonb, duration_seconds integer
)
returns jsonb language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'questionType', 'single_choice',
    'question', checkpoint->'question',
    'options', checkpoint->'options',
    'correctIndices', jsonb_build_array(checkpoint->'correctIndex'),
    'referenceAnswer', '', 'rubric', '',
    'explanation', checkpoint->'feedback',
    'difficulty', 'basico', 'durationSeconds', duration_seconds
  )
$$;

-- Una única selección sirve tanto al preview como al snapshot de inicio.
-- No copia checkpoints al banco ni usa estimated_minutes de las lecciones.
-- Solo omite un checkpoint si un single_choice del banco tiene EXACTAMENTE
-- el mismo enunciado, opciones ordenadas e índice correcto. El banco prevalece.
-- No aplica equivalencia semántica, no borra ni fusiona contenido original.
create function app_private.exam_sources(target_document_id uuid)
returns table(source_type text, source_id uuid, definition jsonb)
language sql stable security definer set search_path = ''
as $$
  select 'quiz'::text, q.id, app_private.exam_definition(q)
  from public.training_quizzes q where q.document_id = target_document_id
  union all
  select 'checkpoint'::text, l.id,
    app_private.exam_checkpoint_definition(l.checkpoint_question, s.duration_seconds)
  from public.training_lessons l
  left join app_private.exam_checkpoint_settings s on s.lesson_id = l.id
  where l.document_id = target_document_id
    and l.checkpoint_question is not null
    and l.checkpoint_question not in ('null'::jsonb, '{}'::jsonb)
    and not exists (
      select 1 from public.training_quizzes q
      where q.document_id = target_document_id and q.question_type = 'single_choice'
        and to_jsonb(q.question) = l.checkpoint_question->'question'
        and q.options = l.checkpoint_question->'options'
        and app_private.exam_definition(q)->'correctIndices'
          = jsonb_build_array(l.checkpoint_question->'correctIndex')
    )
$$;

create function app_private.exam_require_document_manager(target_document_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform app_private.exam_require_enabled();
  if not exists (
    select 1 from public.training_documents d where d.id = target_document_id
      and (public.has_training_role(array['admin'])
        or (public.has_training_role(array['formador']) and d.created_by = auth.uid()))
  ) then raise exception using errcode = 'P0002', message = 'MATERIAL_NOT_FOUND'; end if;
end;
$$;

create function public.training_exam_preview(target_document_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare total integer; seconds integer; valid boolean;
begin
  perform app_private.exam_require_enabled();
  -- Un asesor debe cumplir los mismos requisitos de acceso del inicio.
  if not exists (
    select 1 from public.training_documents d where d.id = target_document_id
      and (
        public.has_training_role(array['admin'])
        or (public.has_training_role(array['formador']) and d.created_by = auth.uid())
        or (public.has_training_role(array['asesor']) and d.status = 'published'
          and d.created_by <> auth.uid()
          and public.training_document_assigned_to_current_user(d.id))
      )
  ) then raise exception using errcode = 'P0002', message = 'MATERIAL_NOT_FOUND'; end if;
  select count(*)::integer,
    coalesce(bool_and(app_private.exam_valid_definition(x.definition)), false),
    sum(case when app_private.exam_valid_definition(x.definition)
      then (x.definition->>'durationSeconds')::integer else 0 end)::integer
  into total, valid, seconds from app_private.exam_sources(target_document_id) x;
  valid := valid and total between 1 and 50;
  -- No se devuelve una suma parcial si falta configurar una sola pregunta.
  return jsonb_build_object('documentId', target_document_id, 'ready', valid,
    'questionCount', total, 'durationSeconds', case when valid then seconds else null end);
end;
$$;

create function public.training_exam_checkpoint_configuration(target_document_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  perform app_private.exam_require_document_manager(target_document_id);
  return jsonb_build_object('documentId', target_document_id, 'checkpoints', coalesce((
    select jsonb_agg(jsonb_build_object(
      'lessonId', l.id, 'title', l.title, 'checkpoint', l.checkpoint_question,
      'durationSeconds', s.duration_seconds,
      'includedInExam', exists (
        select 1 from app_private.exam_sources(target_document_id) x
        where x.source_type = 'checkpoint' and x.source_id = l.id
      ),
      'valid', app_private.exam_valid_definition(
        app_private.exam_checkpoint_definition(l.checkpoint_question, s.duration_seconds)
      )
    ) order by l.lesson_order, l.id)
    from public.training_lessons l
    left join app_private.exam_checkpoint_settings s on s.lesson_id = l.id
    where l.document_id = target_document_id and l.checkpoint_question is not null
      and l.checkpoint_question not in ('null'::jsonb, '{}'::jsonb)
  ), '[]'::jsonb));
end;
$$;

create function public.training_exam_configure_checkpoint(
  target_lesson_id uuid, duration_seconds integer
)
returns void language plpgsql security definer set search_path = ''
as $$
declare target_document uuid; checkpoint jsonb;
begin
  perform app_private.exam_require_enabled();
  select document_id into target_document from public.training_lessons where id = target_lesson_id;
  perform app_private.exam_require_document_manager(target_document);
  -- Mismo orden de bloqueo que inicio/configuración de preguntas/ingesta.
  perform 1 from public.training_documents where id = target_document for update;
  perform app_private.exam_require_document_manager(target_document);
  select checkpoint_question into checkpoint from public.training_lessons
    where id = target_lesson_id and document_id = target_document for share;
  if not found then raise exception using errcode = 'P0002', message = 'QUESTION_NOT_FOUND'; end if;
  if not app_private.exam_valid_definition(
    app_private.exam_checkpoint_definition(checkpoint, duration_seconds)
  ) then raise exception using errcode = '22023', message = 'INVALID_QUESTION'; end if;
  insert into app_private.exam_checkpoint_settings values(target_lesson_id, duration_seconds)
    on conflict(lesson_id) do update set duration_seconds = excluded.duration_seconds;
end;
$$;

create or replace function public.training_exam_start(target_document_id uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare a uuid; d public.training_documents; q record;
  total_seconds integer := 0; total_questions integer := 0;
  snapshots jsonb := '[]'::jsonb; start_time timestamptz;
begin
  perform app_private.exam_require_enabled();
  if not public.has_training_role(array['asesor']) then
    raise exception using errcode = '42501', message = 'ACCESS_DENIED';
  end if;
  perform app_private.exam_expire(auth.uid());
  if exists(select 1 from app_private.exam_attempts
    where advisor_id = auth.uid() and status = 'in_progress') then
    raise exception using errcode = 'P0001', message = 'EXAM_IN_PROGRESS';
  end if;
  select * into d from public.training_documents
    where id = target_document_id and status = 'published' for update;
  if not found or not public.training_document_assigned_to_current_user(target_document_id) then
    raise exception using errcode = 'P0002', message = 'MATERIAL_NOT_FOUND';
  end if;
  if d.created_by = auth.uid() then
    raise exception using errcode = '42501', message = 'SELF_EXAM_FORBIDDEN';
  end if;
  -- También coordina con edición legacy de lecciones, que puede no bloquear
  -- primero el documento. La selección se construye después de estos bloqueos.
  perform 1 from public.training_lessons where document_id = d.id order by id for share;
  perform 1 from public.training_quizzes where document_id = d.id order by id for share;
  for q in select * from app_private.exam_sources(target_document_id)
    order by source_type, source_id
  loop
    if not app_private.exam_valid_definition(q.definition) then
      raise exception using errcode = 'P0001', message = 'EXAM_NOT_CONFIGURED';
    end if;
    total_seconds := total_seconds + (q.definition->>'durationSeconds')::integer;
    total_questions := total_questions + 1;
    snapshots := snapshots || jsonb_build_array(jsonb_build_object(
      'sourceType', q.source_type, 'sourceId', q.source_id, 'definition', q.definition
    ));
  end loop;
  if total_questions not between 1 and 50 then
    raise exception using errcode = 'P0001', message = 'EXAM_NOT_CONFIGURED';
  end if;
  start_time := clock_timestamp();
  insert into app_private.exam_attempts(
    advisor_id, document_id, source_document_id, document_title, owner_id, started_at, expires_at
  ) values (
    auth.uid(), d.id, d.id, d.title, d.created_by, start_time,
    start_time + total_seconds * interval '1 second'
  ) returning id into a;
  insert into app_private.exam_questions(attempt_id, source_quiz_id, source_lesson_id, ordinal, definition)
  select a,
    case when snap.value->>'sourceType' = 'quiz' then (snap.value->>'sourceId')::uuid end,
    case when snap.value->>'sourceType' = 'checkpoint' then (snap.value->>'sourceId')::uuid end,
    snap.ordinality, snap.value->'definition'
  from jsonb_array_elements(snapshots) with ordinality snap;
  insert into public.training_quiz_submissions(advisor_id, attempt_id, question_id)
  select auth.uid(), a, id from app_private.exam_questions where attempt_id = a;
  return a;
end;
$$;

-- Conserva la fachada vigente (incluida ocultación del banco). Durante examen
-- bloquea el currículo completo para impedir consultas de soluciones checkpoint.
-- No puede retirar contenido que el asesor ya hubiera leído antes de comenzar.
alter function public.training_get_curriculum(uuid) set schema app_private;
alter function app_private.training_get_curriculum(uuid) rename to exam_curriculum_before_checkpoints;
revoke all on function app_private.exam_curriculum_before_checkpoints(uuid)
  from public, anon, authenticated, service_role, backend_session_worker;
create function public.training_get_curriculum(target_document_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  perform public.training_assert_chat_allowed();
  return app_private.exam_curriculum_before_checkpoints(target_document_id);
end;
$$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as signature from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app_private' and p.proname like 'exam_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role, backend_session_worker', f.signature);
  end loop;
  for f in select p.oid::regprocedure as signature from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'training_exam_preview', 'training_exam_checkpoint_configuration',
      'training_exam_configure_checkpoint', 'training_exam_start', 'training_get_curriculum'
    )
  loop
    execute format('revoke all on function %s from public, anon, service_role, backend_session_worker', f.signature);
    execute format('grant execute on function %s to authenticated', f.signature);
  end loop;
end;
$$;
notify pgrst, 'reload schema';
commit;
