-- REVISAR Y RESPALDAR ANTES DE APLICAR EN PRODUCCIÓN. No es una baseline.
-- Presupone el esquema formativo real. No ejecutado automáticamente.
-- Fase 1/2: motor de exámenes. Queda desactivado.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table app_private.exam_settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  integrations_ready boolean not null default false
);
insert into app_private.exam_settings default values;

alter table public.training_quizzes
  add column question_type text not null default 'single_choice',
  add column duration_seconds integer,
  add column correct_indices integer[],
  add column reference_answer text,
  add column rubric text;
alter table public.training_quizzes
  alter column correct_index drop not null,
  drop constraint training_quizzes_options_check,
  add constraint training_quizzes_type_check check (
    question_type in ('single_choice', 'multiple_choice', 'true_false', 'open_text')
  ),
  add constraint training_quizzes_duration_check check (
    duration_seconds between 15 and 3600
  ),
  add constraint training_quizzes_solution_shape check (
    (question_type in ('single_choice','true_false')
      and correct_index is not null
      and (correct_indices is null or correct_indices = array[correct_index]))
    or (question_type = 'multiple_choice' and correct_index is null
      and coalesce(cardinality(correct_indices),0) between 2 and 8)
    or (question_type = 'open_text' and correct_index is null
      and coalesce(cardinality(correct_indices),0) = 0)
  ),
  add constraint training_quizzes_options_check check (
    jsonb_typeof(options) = 'array'
    and jsonb_array_length(options) <= 8
    and (
      (question_type = 'open_text' and jsonb_array_length(options) = 0)
      or (question_type <> 'open_text' and jsonb_array_length(options) >= 2)
    )
  );
-- No se inventan tiempos para preguntas existentes. El formador los configura.

create table app_private.exam_attempts (
  id uuid primary key default gen_random_uuid(),
  sequence_number bigint generated always as identity unique,
  advisor_id uuid not null references auth.users(id) on delete cascade,
  document_id uuid references public.training_documents(id) on delete set null,
  source_document_id uuid not null,
  document_title text not null,
  owner_id uuid not null,
  started_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  submitted_at timestamptz,
  status text not null default 'in_progress'
    check (status in ('in_progress', 'pending_review', 'graded')),
  grade numeric(4,2),
  check (expires_at > started_at),
  check (
    (status = 'in_progress' and submitted_at is null and grade is null)
    or (status = 'pending_review' and submitted_at is not null and grade is null)
    or (status = 'graded' and submitted_at is not null
      and grade is not null and grade between 1 and 10)
  )
);
create unique index exam_one_active_per_advisor
  on app_private.exam_attempts(advisor_id) where status = 'in_progress';
create index exam_history on app_private.exam_attempts(
  advisor_id, source_document_id, grade desc, sequence_number desc
);

create table app_private.exam_questions (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references app_private.exam_attempts(id) on delete cascade,
  source_quiz_id uuid references public.training_quizzes(id) on delete set null,
  ordinal integer not null,
  definition jsonb not null,
  unique(attempt_id, ordinal)
);

alter table public.training_quiz_submissions
  add column id uuid not null default gen_random_uuid(),
  add column attempt_id uuid references app_private.exam_attempts(id) on delete cascade,
  add column question_id uuid references app_private.exam_questions(id) on delete cascade,
  add column response jsonb,
  add column revision integer not null default 0 check (revision >= 0),
  add column reviewed_by uuid references auth.users(id) on delete set null,
  add column reviewed_at timestamptz,
  add column review_feedback text,
  add column legacy_snapshot jsonb;
-- Conserva respuestas anteriores, sin presentarlas como exámenes históricos.
update public.training_quiz_submissions s
set legacy_snapshot = to_jsonb(q)
from public.training_quizzes q where q.id = s.quiz_id;
alter table public.training_quiz_submissions
  drop constraint training_quiz_submissions_pkey,
  add primary key(id),
  add unique(advisor_id, quiz_id),
  add unique(attempt_id, question_id),
  drop constraint training_quiz_submissions_quiz_id_fkey,
  alter column quiz_id drop not null,
  alter column selected_index drop not null,
  alter column is_correct drop not null,
  add foreign key(quiz_id) references public.training_quizzes(id) on delete set null,
  add constraint exam_response_link check (
    (attempt_id is null and question_id is null and response is null
      and selected_index is not null and is_correct is not null)
    or
    (attempt_id is not null and question_id is not null
      and quiz_id is null and selected_index is null)
  );
-- Los intentos nuevos usan snapshot: nunca una FK CASCADE al banco de preguntas.

create table app_private.exam_suggestions (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.training_quiz_submissions(id) on delete cascade,
  actor_id uuid not null references auth.users(id),
  answer_revision integer not null,
  suggestion jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
create table app_private.exam_reviews (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null references public.training_quiz_submissions(id) on delete cascade,
  actor_id uuid not null references auth.users(id),
  is_correct boolean not null,
  feedback text not null,
  suggestion_id uuid references app_private.exam_suggestions(id),
  created_at timestamptz not null default clock_timestamp()
);

create function app_private.exam_archive_legacy_question()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  update public.training_quiz_submissions set legacy_snapshot = coalesce(legacy_snapshot, to_jsonb(old))
    where quiz_id = old.id and attempt_id is null;
  return old;
end;
$$;
create trigger exam_archive_legacy_question before delete on public.training_quizzes
  for each row execute function app_private.exam_archive_legacy_question();

alter table app_private.exam_settings enable row level security;
alter table app_private.exam_attempts enable row level security;
alter table app_private.exam_questions enable row level security;
alter table app_private.exam_suggestions enable row level security;
alter table app_private.exam_reviews enable row level security;
revoke all on app_private.exam_settings, app_private.exam_attempts,
  app_private.exam_questions, app_private.exam_suggestions, app_private.exam_reviews
  from public, anon, authenticated, service_role, backend_session_worker;
revoke all on all sequences in schema app_private from anon, authenticated;
alter table public.training_quiz_submissions enable row level security;
revoke all on public.training_quiz_submissions from public, anon, authenticated;
-- REVOKE de tabla no elimina grants por columna que pudieran existir.
do $$
declare col record;
begin
  for col in select attname from pg_attribute
    where attrelid = 'public.training_quiz_submissions'::regclass
      and attnum > 0 and not attisdropped
  loop
    execute format(
      'revoke all (%I) on public.training_quiz_submissions from public, anon, authenticated',
      col.attname
    );
  end loop;
end;
$$;

create function app_private.exam_enabled()
returns boolean language sql stable security definer set search_path = ''
as $$ select enabled from app_private.exam_settings where singleton $$;

create function app_private.exam_require_enabled()
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (
    select 1 from app_private.exam_settings where enabled and integrations_ready
  ) then
    raise exception using errcode = 'P0001', message = 'EXAMS_DISABLED';
  end if;
end;
$$;

create function app_private.exam_lock(target_user uuid)
returns void language sql volatile security definer set search_path = ''
as $$ select pg_catalog.pg_advisory_xact_lock(
  pg_catalog.hashtextextended(target_user::text, 13012026)
) $$;

create function app_private.exam_can_review(target_attempt uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from app_private.exam_attempts a
    where a.id = target_attempt and a.advisor_id <> auth.uid()
      and (
        public.has_training_role(array['admin'])
        or (
          public.has_training_role(array['formador'])
          and coalesce(
            (select d.created_by from public.training_documents d where d.id = a.document_id),
            a.owner_id
          ) = auth.uid()
        )
      )
  )
$$;

create function app_private.exam_definition(q public.training_quizzes)
returns jsonb language sql immutable set search_path = ''
as $$
  select jsonb_build_object(
    'questionType', q.question_type, 'question', q.question,
    'options', q.options, 'correctIndices',
      coalesce(q.correct_indices, case when q.correct_index is null
        then array[]::integer[] else array[q.correct_index] end),
    'referenceAnswer', coalesce(q.reference_answer, ''),
    'rubric', coalesce(q.rubric, ''),
    'explanation', q.explanation, 'durationSeconds', q.duration_seconds,
    'difficulty', q.difficulty
  )
$$;

create function app_private.exam_valid_definition(d jsonb)
returns boolean language plpgsql immutable set search_path = ''
as $$
declare kind text; opts jsonb; indices jsonb; idx integer; unique_count integer;
begin
  if jsonb_typeof(d) <> 'object' then return false; end if;
  kind := d->>'questionType'; opts := d->'options'; indices := d->'correctIndices';
  if kind is null or kind not in ('single_choice','multiple_choice','true_false','open_text')
    or coalesce(length(btrim(d->>'question')), 0) not between 1 and 2000
    or coalesce(length(btrim(d->>'explanation')), 0) not between 1 and 4000
    or coalesce(d->>'difficulty', '') not in ('basico','intermedio','critico')
    or jsonb_typeof(d->'durationSeconds') is distinct from 'number'
    or coalesce((d->>'durationSeconds')::integer, 0) not between 15 and 3600
    or jsonb_typeof(opts) is distinct from 'array'
    or jsonb_typeof(indices) is distinct from 'array'
  then return false; end if;
  if kind = 'open_text' then
    return jsonb_array_length(opts) = 0 and jsonb_array_length(indices) = 0
      and coalesce(length(btrim(d->>'referenceAnswer')), 0) between 1 and 8000
      and coalesce(length(btrim(d->>'rubric')), 0) between 1 and 8000;
  end if;
  if jsonb_array_length(opts) not between 2 and 8
    or exists(select 1 from jsonb_array_elements(opts) x
      where jsonb_typeof(x) <> 'string' or length(btrim(x #>> '{}')) not between 1 and 500)
    or jsonb_array_length(indices) < 1
    or (kind <> 'multiple_choice' and jsonb_array_length(indices) <> 1)
    or (kind = 'multiple_choice' and jsonb_array_length(indices) < 2)
    or (kind = 'true_false' and opts <> '["Verdadero","Falso"]'::jsonb)
  then return false; end if;
  for idx in select value::text::integer from jsonb_array_elements(indices) loop
    if idx < 0 or idx >= jsonb_array_length(opts) then return false; end if;
  end loop;
  select count(distinct value) into unique_count from jsonb_array_elements(indices);
  return unique_count = jsonb_array_length(indices);
exception when others then return false;
end;
$$;

create function app_private.exam_recalculate(target_attempt uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare remaining integer; correct integer; total integer;
begin
  select count(*), count(*) filter(where is_correct),
    count(*) filter(where is_correct is null)
  into total, correct, remaining
  from public.training_quiz_submissions where attempt_id = target_attempt;
  if total = 0 then raise exception 'EMPTY_EXAM'; end if;
  update app_private.exam_attempts
  set status = case when remaining > 0 then 'pending_review' else 'graded' end,
      grade = case when remaining > 0 then null
        else round(greatest(1::numeric, 10::numeric * correct / total), 2) end
  where id = target_attempt and status <> 'in_progress';
end;
$$;

create function app_private.exam_finish(target_attempt uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  -- El llamante ya posee el bloqueo por asesor y por intento.
  update public.training_quiz_submissions s
  set submitted_at = least(clock_timestamp(), attempt.expires_at),
    is_correct = case
    when s.response is null then false
    when q.definition->>'questionType' = 'open_text' then null
    when q.definition->>'questionType' = 'true_false' then
      (case when (s.response->>'value')::boolean then 0 else 1 end)
        = (q.definition->'correctIndices'->>0)::integer
    else
      (select array_agg(x::integer order by x::integer)
        from jsonb_array_elements_text(s.response->'selectedIndices') x)
      =
      (select array_agg(x::integer order by x::integer)
        from jsonb_array_elements_text(q.definition->'correctIndices') x)
    end
  from app_private.exam_questions q, app_private.exam_attempts attempt
  where s.attempt_id = target_attempt and q.id = s.question_id
    and attempt.id = target_attempt;
  update app_private.exam_attempts set status = 'pending_review',
    submitted_at = least(clock_timestamp(), expires_at)
  where id = target_attempt and status = 'in_progress';
  perform app_private.exam_recalculate(target_attempt);
end;
$$;

create function app_private.exam_expire(target_user uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare a record;
begin
  perform app_private.exam_lock(target_user);
  for a in select id from app_private.exam_attempts
    where advisor_id = target_user and status = 'in_progress'
      and expires_at <= clock_timestamp() for update
  loop perform app_private.exam_finish(a.id); end loop;
end;
$$;

create function public.training_assert_chat_allowed()
returns void language plpgsql volatile security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'ACCESS_DENIED';
  end if;
  if app_private.exam_enabled() then
    perform app_private.exam_expire(auth.uid());
    if exists(select 1 from app_private.exam_attempts
      where advisor_id = auth.uid() and status = 'in_progress') then
      raise exception using errcode = 'P0001', message = 'EXAM_IN_PROGRESS';
    end if;
  end if;
end;
$$;

create function public.training_exam_start(target_document_id uuid)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare a uuid; d public.training_documents; q public.training_quizzes;
  total_seconds integer := 0; total_questions integer := 0; payload jsonb;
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
  -- También serializa el inicio con ediciones/reprocesado de este documento.
  select * into d from public.training_documents
    where id = target_document_id and status = 'published' for update;
  if not found or not public.training_document_assigned_to_current_user(target_document_id) then
    raise exception using errcode = 'P0002', message = 'MATERIAL_NOT_FOUND';
  end if;
  if d.created_by = auth.uid() then
    raise exception using errcode = '42501', message = 'SELF_EXAM_FORBIDDEN';
  end if;
  for q in select * from public.training_quizzes
    where document_id = target_document_id order by created_at, id for share
  loop
    payload := app_private.exam_definition(q);
    if not app_private.exam_valid_definition(payload) then
      raise exception using errcode = 'P0001', message = 'EXAM_NOT_CONFIGURED';
    end if;
    total_seconds := total_seconds + q.duration_seconds;
    total_questions := total_questions + 1;
    snapshots := snapshots || jsonb_build_array(
      payload || jsonb_build_object('sourceQuizId', q.id)
    );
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
  insert into app_private.exam_questions(attempt_id, source_quiz_id, ordinal, definition)
  select a, (snap.value->>'sourceQuizId')::uuid, snap.ordinality, snap.value - 'sourceQuizId'
  from jsonb_array_elements(snapshots) with ordinality snap;
  insert into public.training_quiz_submissions(advisor_id, attempt_id, question_id)
  select auth.uid(), a, id from app_private.exam_questions where attempt_id = a;
  return a;
end;
$$;

create function public.training_exam_get(target_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare a app_private.exam_attempts; reviewer boolean;
begin
  perform app_private.exam_require_enabled();
  select * into a from app_private.exam_attempts where id = target_attempt_id;
  if not found or (a.advisor_id <> auth.uid()
    and not app_private.exam_can_review(a.id)) then
    raise exception using errcode = 'P0002', message = 'EXAM_NOT_FOUND';
  end if;
  perform app_private.exam_expire(a.advisor_id);
  select * into a from app_private.exam_attempts where id = target_attempt_id;
  reviewer := app_private.exam_can_review(a.id);
  return jsonb_build_object(
    'id', a.id, 'documentId', a.source_document_id, 'title', a.document_title,
    'advisorId', a.advisor_id, 'status', a.status, 'grade', a.grade,
    'startedAt', a.started_at, 'expiresAt', a.expires_at,
    'submittedAt', a.submitted_at,
    'questions', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', q.id, 'submissionId', s.id, 'ordinal', q.ordinal,
          'questionType', q.definition->'questionType',
          'question', q.definition->'question', 'options', q.definition->'options',
          'durationSeconds', q.definition->'durationSeconds',
          'response', s.response, 'revision', s.revision,
          'isCorrect', case when a.status = 'in_progress' then null else s.is_correct end,
          'reviewedBy', s.reviewed_by, 'reviewedAt', s.reviewed_at
        ) || case when reviewer or a.status = 'graded' then
          jsonb_build_object('correctIndices', q.definition->'correctIndices',
            'explanation', q.definition->'explanation', 'feedback', s.review_feedback)
          else '{}'::jsonb end
        || case when reviewer then jsonb_build_object(
          'referenceAnswer', q.definition->'referenceAnswer', 'rubric', q.definition->'rubric',
          'suggestions', coalesce((
            select jsonb_agg(jsonb_build_object(
              'id', ai.id, 'answerRevision', ai.answer_revision, 'suggestion', ai.suggestion
            ) order by ai.created_at) from app_private.exam_suggestions ai
            where ai.submission_id = s.id
          ), '[]'::jsonb)
        ) else '{}'::jsonb end
        order by q.ordinal
      ) from app_private.exam_questions q
      join public.training_quiz_submissions s on s.question_id = q.id
      where q.attempt_id = a.id
    ), '[]'::jsonb)
  );
end;
$$;

create function public.training_exam_save(
  target_attempt_id uuid, target_question_id uuid, answer jsonb, expected_revision integer
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare a app_private.exam_attempts; q app_private.exam_questions;
  s public.training_quiz_submissions; kind text; idx integer; n integer;
begin
  perform app_private.exam_require_enabled();
  perform app_private.exam_expire(auth.uid());
  select * into a from app_private.exam_attempts
    where id = target_attempt_id and advisor_id = auth.uid() for update;
  if not found then raise exception using errcode = 'P0002', message = 'EXAM_NOT_FOUND'; end if;
  if a.status <> 'in_progress' then
    return jsonb_build_object('saved', false, 'reason', 'EXAM_CLOSED');
  end if;
  select * into q from app_private.exam_questions
    where id = target_question_id and attempt_id = a.id;
  if not found then raise exception using errcode = 'P0002', message = 'QUESTION_NOT_FOUND'; end if;
  select * into s from public.training_quiz_submissions where question_id = q.id for update;
  if s.revision <> expected_revision then
    raise exception using errcode = 'P0001', message = 'EXAM_REVISION_CONFLICT';
  end if;
  kind := q.definition->>'questionType';
  if answer is not null then
    if jsonb_typeof(answer) <> 'object' or
      (select count(*) from jsonb_object_keys(answer)) <> 1 then
      raise exception using errcode = '22023', message = 'INVALID_ANSWER';
    end if;
    if kind = 'open_text' then
      if jsonb_typeof(answer->'text') is distinct from 'string'
        or length(btrim(answer->>'text')) not between 1 and 8000 then
        raise exception using errcode = '22023', message = 'INVALID_ANSWER';
      end if;
      answer := jsonb_build_object('text', btrim(answer->>'text'));
    elsif kind = 'true_false' then
      if jsonb_typeof(answer->'value') is distinct from 'boolean' then
        raise exception using errcode = '22023', message = 'INVALID_ANSWER';
      end if;
    else
      if jsonb_typeof(answer->'selectedIndices') is distinct from 'array' then
        raise exception using errcode = '22023', message = 'INVALID_ANSWER';
      end if;
      n := jsonb_array_length(answer->'selectedIndices');
      if n not between 1 and 8 or (kind = 'single_choice' and n <> 1)
        or (select count(distinct value) from jsonb_array_elements(answer->'selectedIndices')) <> n
      then raise exception using errcode = '22023', message = 'INVALID_ANSWER'; end if;
      for idx in select value::text::integer from jsonb_array_elements(answer->'selectedIndices') loop
        if idx < 0 or idx >= jsonb_array_length(q.definition->'options') then
          raise exception using errcode = '22023', message = 'INVALID_ANSWER';
        end if;
      end loop;
    end if;
  end if;
  update public.training_quiz_submissions
    set response = answer, revision = revision + 1
    where id = s.id returning * into s;
  return jsonb_build_object('saved', true, 'revision', s.revision);
end;
$$;

create function public.training_exam_submit(target_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare a app_private.exam_attempts;
begin
  perform app_private.exam_require_enabled();
  perform app_private.exam_expire(auth.uid());
  select * into a from app_private.exam_attempts
    where id = target_attempt_id and advisor_id = auth.uid() for update;
  if not found then raise exception using errcode = 'P0002', message = 'EXAM_NOT_FOUND'; end if;
  if a.status = 'in_progress' then perform app_private.exam_finish(a.id); end if;
  return public.training_exam_get(a.id);
end;
$$;

create function public.training_exam_list(before_sequence bigint default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare target_user uuid;
begin
  perform app_private.exam_require_enabled();
  -- Cierra también intentos vencidos de la página que consulta el formador.
  -- Orden global por asesor para evitar inversión de bloqueos entre revisores.
  for target_user in
    select distinct page.advisor_id from (
      select x.advisor_id, x.status, x.expires_at from app_private.exam_attempts x
      where (x.advisor_id = auth.uid() or app_private.exam_can_review(x.id))
        and (before_sequence is null or x.sequence_number < before_sequence)
      order by x.sequence_number desc limit 50
    ) page where page.status = 'in_progress' and page.expires_at <= clock_timestamp()
    order by page.advisor_id
  loop perform app_private.exam_expire(target_user); end loop;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', a.id, 'advisorId', a.advisor_id, 'documentId', a.source_document_id,
      'title', a.document_title, 'status', a.status, 'grade', a.grade,
      'sequenceNumber', a.sequence_number,
      'startedAt', a.started_at, 'submittedAt', a.submitted_at,
      'isBest', a.status = 'graded' and not exists(
        select 1 from app_private.exam_attempts b
        where b.advisor_id = a.advisor_id and b.source_document_id = a.source_document_id
          and b.status = 'graded' and (b.grade, b.sequence_number) > (a.grade, a.sequence_number)
      )
    ) order by a.sequence_number desc)
    from (
      select x.* from app_private.exam_attempts x
      where (x.advisor_id = auth.uid() or app_private.exam_can_review(x.id))
        and (before_sequence is null or x.sequence_number < before_sequence)
      order by x.sequence_number desc limit 50
    ) a
  ), '[]'::jsonb);
end;
$$;

create function public.training_exam_review_material(target_submission_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare s public.training_quiz_submissions; q app_private.exam_questions;
begin
  perform app_private.exam_require_enabled();
  select * into s from public.training_quiz_submissions where id = target_submission_id;
  if not found or s.attempt_id is null or not app_private.exam_can_review(s.attempt_id) then
    raise exception using errcode = 'P0002', message = 'REVIEW_NOT_FOUND';
  end if;
  select * into q from app_private.exam_questions where id = s.question_id;
  if q.definition->>'questionType' <> 'open_text' or s.response is null
    or s.is_correct is not null or not exists(
      select 1 from app_private.exam_attempts where id = s.attempt_id and status = 'pending_review'
    ) then raise exception using errcode = 'P0001', message = 'REVIEW_CLOSED'; end if;
  return jsonb_build_object(
    'submissionId', s.id, 'revision', s.revision,
    'question', q.definition->'question', 'referenceAnswer', q.definition->'referenceAnswer',
    'rubric', q.definition->'rubric', 'answer', s.response->'text'
  );
end;
$$;

create function public.training_exam_store_suggestion(
  target_submission_id uuid, expected_revision integer, suggestion jsonb
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare material jsonb; result uuid;
begin
  material := public.training_exam_review_material(target_submission_id);
  perform 1 from public.training_quiz_submissions where id = target_submission_id for update;
  material := public.training_exam_review_material(target_submission_id);
  if (material->>'revision')::integer <> expected_revision then
    raise exception using errcode = 'P0001', message = 'EXAM_REVISION_CONFLICT';
  end if;
  if jsonb_typeof(suggestion) <> 'object'
    or (select count(*) from jsonb_object_keys(suggestion)) <> 2
    or jsonb_typeof(suggestion->'suggestedCorrect') is distinct from 'boolean'
    or jsonb_typeof(suggestion->'reason') is distinct from 'string'
    or length(btrim(suggestion->>'reason')) not between 1 and 4000 then
    raise exception using errcode = '22023', message = 'INVALID_SUGGESTION';
  end if;
  insert into app_private.exam_suggestions(submission_id, actor_id, answer_revision, suggestion)
    values(target_submission_id, auth.uid(), expected_revision, suggestion)
    returning id into result;
  -- Intencionadamente NO cambia is_correct, status ni grade.
  return result;
end;
$$;

create function public.training_exam_review(
  target_submission_id uuid, expected_revision integer, decision boolean,
  feedback text, source_suggestion_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare s public.training_quiz_submissions; a app_private.exam_attempts;
begin
  perform app_private.exam_require_enabled();
  select * into s from public.training_quiz_submissions where id = target_submission_id;
  if not found or s.attempt_id is null or not app_private.exam_can_review(s.attempt_id) then
    raise exception using errcode = 'P0002', message = 'REVIEW_NOT_FOUND';
  end if;
  perform app_private.exam_lock(s.advisor_id);
  select * into a from app_private.exam_attempts where id = s.attempt_id for update;
  perform public.training_exam_review_material(s.id);
  select * into s from public.training_quiz_submissions where id = target_submission_id for update;
  if s.revision <> expected_revision then
    raise exception using errcode = 'P0001', message = 'EXAM_REVISION_CONFLICT';
  end if;
  if decision is null or feedback is null or length(btrim(feedback)) not between 1 and 4000 then
    raise exception using errcode = '22023', message = 'INVALID_REVIEW';
  end if;
  if source_suggestion_id is not null and not exists(
    select 1 from app_private.exam_suggestions where id = source_suggestion_id
      and submission_id = s.id and answer_revision = expected_revision
  ) then raise exception using errcode = '22023', message = 'INVALID_SUGGESTION'; end if;
  update public.training_quiz_submissions
    set is_correct = decision, reviewed_by = auth.uid(), reviewed_at = clock_timestamp(),
      review_feedback = btrim(feedback), revision = revision + 1
    where id = s.id;
  insert into app_private.exam_reviews(submission_id, actor_id, is_correct, feedback, suggestion_id)
    values(s.id, auth.uid(), decision, btrim(feedback), source_suggestion_id);
  perform app_private.exam_recalculate(a.id);
  return public.training_exam_get(a.id);
end;
$$;

create function public.training_exam_configure_question(target_quiz_id uuid, definition jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
declare q public.training_quizzes; d public.training_documents;
begin
  perform app_private.exam_require_enabled();
  select * into q from public.training_quizzes where id = target_quiz_id;
  select * into d from public.training_documents where id = q.document_id for update;
  if q.id is null or not (
    public.has_training_role(array['admin'])
    or (public.has_training_role(array['formador']) and d.created_by = auth.uid())
  ) then raise exception using errcode = '42501', message = 'ACCESS_DENIED'; end if;
  if not app_private.exam_valid_definition(definition) then
    raise exception using errcode = '22023', message = 'INVALID_QUESTION';
  end if;
  update public.training_quizzes set
    question_type = definition->>'questionType', question = definition->>'question',
    options = definition->'options',
    correct_indices = array(select value::integer
      from jsonb_array_elements_text(definition->'correctIndices')),
    correct_index = case when definition->>'questionType' in ('single_choice','true_false')
      then (definition->'correctIndices'->>0)::integer else null end,
    reference_answer = definition->>'referenceAnswer', rubric = definition->>'rubric',
    explanation = definition->>'explanation',
    duration_seconds = (definition->>'durationSeconds')::integer,
    difficulty = definition->>'difficulty'
  where id = q.id and document_id = d.id;
  if not found then
    raise exception using errcode = 'P0002', message = 'QUESTION_NOT_FOUND';
  end if;
end;
$$;

-- Lista cerrada: ningún helper privado queda ejecutable por usuarios de la API.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as signature from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'app_private' and p.proname like 'exam_%'
  loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.signature); end loop;
  for f in select p.oid::regprocedure as signature from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (p.proname like 'training_exam_%' or p.proname = 'training_assert_chat_allowed')
  loop
    execute format('revoke all on function %s from public, anon, service_role', f.signature);
    execute format('grant execute on function %s to authenticated', f.signature);
  end loop;
end;
$$;
notify pgrst, 'reload schema';
commit;
