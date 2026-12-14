-- Fase 2/2. Respaldar definiciones vigentes y revisar antes de ejecutar.
-- Mantiene asignaciones: NO reutilizar el parche RAG anterior sin ese filtro.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local search_path = public, extensions, pg_catalog;

-- Preserva los cuerpos vigentes (incluyendo reglas de asignaciones) bajo nombres
-- privados sin EXECUTE para clientes. Se aplica una sola vez, no es idempotente.
do $$
declare f record; definition text;
begin
  if to_regprocedure('public.match_document_chunks(extensions.vector,integer,uuid)') is null
    or to_regprocedure('public.training_get_curriculum(uuid)') is null
    or to_regprocedure('public.training_submit_quiz(uuid,integer)') is null
    or to_regprocedure('public.training_replace_ingestion(uuid,jsonb,jsonb,jsonb)') is null
  then raise exception 'Falta la baseline formativa; no continuar'; end if;
  definition := pg_get_functiondef(
    'public.match_document_chunks(extensions.vector,integer,uuid)'::regprocedure
  );
  -- Solo operadores sin esquema; no duplica OPERATOR si ya estaba corregido.
  definition := regexp_replace(definition, '\s+<=>\s+', ' OPERATOR(extensions.<=>) ', 'g');
  execute definition;
  for f in select p.oid::regprocedure as signature, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.oid in (
      to_regprocedure('public.match_document_chunks(extensions.vector,integer,uuid)'),
      to_regprocedure('public.training_get_curriculum(uuid)'),
      to_regprocedure('public.training_submit_quiz(uuid,integer)'),
      to_regprocedure('public.training_submit_checkpoint(uuid,integer)'),
      to_regprocedure('public.training_replace_ingestion(uuid,jsonb,jsonb,jsonb)')
    )
  loop
    execute format('alter function %s set schema app_private', f.signature);
    execute format('alter function app_private.%I(%s) rename to %I',
      f.proname, pg_get_function_identity_arguments(f.signature::oid), 'legacy_' || f.proname);
  end loop;
end;
$$;

create function public.match_document_chunks(
  query_embedding extensions.vector, match_count integer, filter_document_id uuid
)
returns table(id uuid, document_id uuid, chunk_index integer, section_title text,
  content text, metadata jsonb, similarity real)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform public.training_assert_chat_allowed();
  return query select * from app_private.legacy_match_document_chunks(
    query_embedding, match_count, filter_document_id
  );
end;
$$;

create function public.training_submit_quiz(target_quiz_id uuid, selected_index integer)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  if app_private.exam_enabled() then
    raise exception using errcode = 'P0001', message = 'FINAL_EXAM_REQUIRED';
  end if;
  return app_private.legacy_training_submit_quiz(target_quiz_id, selected_index);
end;
$$;

create function public.training_submit_checkpoint(target_lesson_id uuid, selected_index integer)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  perform public.training_assert_chat_allowed();
  if to_regprocedure('app_private.legacy_training_submit_checkpoint(uuid,integer)') is null then
    raise exception using errcode = 'P0001', message = 'CHECKPOINT_UNAVAILABLE';
  end if;
  return app_private.legacy_training_submit_checkpoint(target_lesson_id, selected_index);
end;
$$;

create function public.training_get_curriculum(target_document_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare result jsonb;
begin
  result := app_private.legacy_training_get_curriculum(target_document_id);
  if app_private.exam_enabled() then
    if not public.has_training_role(array['admin','formador']) or exists (
      select 1 from app_private.exam_attempts
      where advisor_id = auth.uid() and status = 'in_progress'
        and expires_at > clock_timestamp()
    ) then
      result := jsonb_set(result, '{quizzes}', '[]'::jsonb);
    else
      result := jsonb_set(result, '{quizzes}', coalesce((
        select jsonb_agg((item - 'correctIndex') || jsonb_strip_nulls(jsonb_build_object(
          'questionType', q.question_type, 'durationSeconds', q.duration_seconds,
          'correctIndices', coalesce(q.correct_indices, array[q.correct_index]),
          'referenceAnswer', q.reference_answer, 'rubric', q.rubric
        )) || case when q.correct_index is not null
          then jsonb_build_object('correctIndex', q.correct_index)
          else '{}'::jsonb end order by q.created_at, q.id)
        from jsonb_array_elements(result->'quizzes') item
        join public.training_quizzes q on q.id = (item->>'id')::uuid
      ), '[]'::jsonb));
    end if;
  end if;
  return result;
end;
$$;

create function public.training_replace_ingestion(
  target_document_id uuid, input_chunks jsonb, input_lessons jsonb, input_quizzes jsonb
)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if app_private.exam_enabled() then
    raise exception using errcode = 'P0001', message = 'FINAL_EXAM_REQUIRED';
  end if;
  perform 1 from public.training_documents where id = target_document_id for update;
  perform app_private.legacy_training_replace_ingestion(
    target_document_id, input_chunks, input_lessons, input_quizzes
  );
end;
$$;

create function public.training_replace_ingestion_v2(
  target_document_id uuid, input_chunks jsonb, input_lessons jsonb, input_quizzes jsonb
)
returns void language plpgsql security definer set search_path = ''
as $$
declare quiz jsonb; definition jsonb;
begin
  perform app_private.exam_require_enabled();
  if not public.has_training_role(array['admin','formador']) then
    raise exception using errcode = '42501', message = 'ACCESS_DENIED';
  end if;
  if jsonb_typeof(input_chunks) is distinct from 'array'
    or jsonb_typeof(input_lessons) is distinct from 'array'
    or jsonb_typeof(input_quizzes) is distinct from 'array'
    or jsonb_array_length(input_chunks) not between 1 and 2000
    or jsonb_array_length(input_lessons) not between 3 and 8
    or jsonb_array_length(input_quizzes) not between 3 and 50 then
    raise exception using errcode = '22023', message = 'INVALID_INGESTION';
  end if;
  perform 1 from public.training_documents
    where id = target_document_id and status = 'processing' for update;
  if not found then raise exception using errcode = 'P0002', message = 'MATERIAL_NOT_FOUND'; end if;
  for quiz in select value from jsonb_array_elements(input_quizzes) loop
    definition := jsonb_build_object(
      'questionType', quiz->'question_type', 'question', quiz->'question',
      'options', quiz->'options', 'correctIndices', quiz->'correct_indices',
      'referenceAnswer', quiz->'reference_answer', 'rubric', quiz->'rubric',
      'durationSeconds', quiz->'duration_seconds',
      'explanation', quiz->'explanation', 'difficulty', quiz->'difficulty'
    );
    if not app_private.exam_valid_definition(definition)
      or not exists(select 1 from jsonb_array_elements(input_lessons) l
        where l->>'lesson_order' = quiz->>'lesson_order') then
      raise exception using errcode = '22023', message = 'INVALID_QUESTION';
    end if;
  end loop;
  delete from public.training_quizzes where document_id = target_document_id;
  delete from public.training_lessons where document_id = target_document_id;
  delete from public.document_chunks where document_id = target_document_id;
  insert into public.document_chunks(document_id, chunk_index, section_title, content, embedding, metadata)
  select target_document_id, (c->>'chunk_index')::integer, nullif(c->>'section_title',''),
    c->>'content', (c->>'embedding')::extensions.vector, coalesce(c->'metadata','{}')
  from jsonb_array_elements(input_chunks) c;
  insert into public.training_lessons(document_id,lesson_order,title,summary,mentor_script,
    key_points,critical_errors,checkpoint_question,estimated_minutes)
  select target_document_id,(l->>'lesson_order')::integer,l->>'title',l->>'summary',
    l->>'mentor_script',l->'key_points',l->'critical_errors',l->'checkpoint_question',
    (l->>'estimated_minutes')::integer from jsonb_array_elements(input_lessons) l;
  insert into public.training_quizzes(document_id,lesson_id,question,options,correct_index,
    explanation,difficulty,question_type,duration_seconds,correct_indices,reference_answer,rubric)
  select target_document_id,l.id,q->>'question',q->'options',
    case when q->>'question_type' in ('single_choice','true_false')
      then (q->'correct_indices'->>0)::integer else null end,
    q->>'explanation',q->>'difficulty',q->>'question_type',(q->>'duration_seconds')::integer,
    array(select value::integer from jsonb_array_elements_text(q->'correct_indices')),
    q->>'reference_answer',q->>'rubric'
  from jsonb_array_elements(input_quizzes) q
  join public.training_lessons l on l.document_id = target_document_id
    and l.lesson_order = (q->>'lesson_order')::integer;
  update public.training_documents set status = 'ready', error_message = null
    where id = target_document_id;
end;
$$;

do $$
declare f record;
begin
  for f in select p.oid::regprocedure as signature from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app_private' and p.proname like 'legacy_%'
  loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.signature); end loop;
  for f in select p.oid::regprocedure as signature from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'match_document_chunks','training_get_curriculum','training_submit_quiz',
      'training_submit_checkpoint','training_replace_ingestion','training_replace_ingestion_v2'
    )
  loop
    execute format('revoke all on function %s from public, anon, service_role', f.signature);
    execute format('grant execute on function %s to authenticated', f.signature);
  end loop;
end;
$$;
update app_private.exam_settings set integrations_ready = true where singleton;
-- enabled continúa false. La activación es un paso separado y autorizado.
notify pgrst, 'reload schema';
commit;
