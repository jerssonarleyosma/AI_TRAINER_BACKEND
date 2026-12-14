begin;

create extension if not exists vector with schema extensions;

insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'training-materials',
  'training-materials',
  false,
  26214400,
  array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
    'text/markdown'
  ]
)
on conflict (id) do update
set
  name = excluded.name,
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create table public.training_documents (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) between 1 and 200),
  description text,
  campaign text not null check (length(btrim(campaign)) between 1 and 100),
  storage_path text not null unique,
  file_name text not null check (length(btrim(file_name)) between 1 and 255),
  mime_type text not null check (mime_type in (
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
    'text/markdown'
  )),
  file_size integer not null check (file_size between 1 and 26214400),
  status text not null default 'uploaded'
    check (status in ('uploaded', 'processing', 'ready', 'published', 'error')),
  error_message text,
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.document_chunks (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null
    references public.training_documents (id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0),
  section_title text,
  content text not null check (length(btrim(content)) > 0),
  embedding extensions.vector(1536) not null,
  metadata jsonb not null default '{}'::jsonb
    check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now(),
  constraint uq_document_chunks_document_index unique (document_id, chunk_index)
);

create index idx_document_chunks_document_id
  on public.document_chunks (document_id);
create index idx_document_chunks_embedding_hnsw
  on public.document_chunks
  using hnsw (embedding extensions.vector_cosine_ops);

create table public.training_lessons (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null
    references public.training_documents (id) on delete cascade,
  lesson_order integer not null check (lesson_order between 1 and 8),
  title text not null check (length(btrim(title)) between 1 and 200),
  summary text not null,
  mentor_script text not null,
  key_points jsonb not null check (jsonb_typeof(key_points) = 'array'),
  critical_errors jsonb not null check (jsonb_typeof(critical_errors) = 'array'),
  checkpoint_question jsonb not null
    check (jsonb_typeof(checkpoint_question) = 'object'),
  estimated_minutes integer not null check (estimated_minutes between 1 and 180),
  created_at timestamptz not null default now(),
  constraint uq_training_lessons_document_order unique (document_id, lesson_order)
);

create table public.training_quizzes (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null
    references public.training_documents (id) on delete cascade,
  lesson_id uuid
    references public.training_lessons (id) on delete cascade,
  question text not null check (length(btrim(question)) between 1 and 2000),
  options jsonb not null
    check (jsonb_typeof(options) = 'array' and jsonb_array_length(options) between 2 and 8),
  correct_index integer not null check (correct_index >= 0),
  explanation text not null,
  difficulty text not null
    check (difficulty in ('basico', 'intermedio', 'critico')),
  created_at timestamptz not null default now(),
  check (correct_index < jsonb_array_length(options))
);

create index idx_training_documents_created_by
  on public.training_documents (created_by, created_at desc);
create index idx_training_documents_status
  on public.training_documents (status, created_at desc);
create index idx_training_lessons_document_order
  on public.training_lessons (document_id, lesson_order);
create index idx_training_quizzes_document_id
  on public.training_quizzes (document_id);

create function public.has_training_role(allowed_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1
    from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    where ur.user_id = auth.uid()
      and r.name = any (allowed_roles)
  );
$$;

revoke all on function public.has_training_role(text[]) from public, anon;
grant execute on function public.has_training_role(text[]) to authenticated;

create trigger on_training_documents_updated
  before update on public.training_documents
  for each row execute function app_private.handle_updated_at();

alter table public.training_documents enable row level security;
alter table public.document_chunks enable row level security;
alter table public.training_lessons enable row level security;
alter table public.training_quizzes enable row level security;

revoke all on table
  public.training_documents,
  public.document_chunks,
  public.training_lessons,
  public.training_quizzes
from public, anon, authenticated;

grant select, insert, update, delete
  on table public.training_documents,
    public.document_chunks
  to authenticated;
grant insert, update, delete on table public.training_lessons to authenticated;
grant select (id) on table public.training_lessons to authenticated;
grant insert, update, delete on table public.training_quizzes to authenticated;

create policy training_documents_manage on public.training_documents
  for all to authenticated
  using (public.has_training_role(array['admin', 'formador']))
  with check (public.has_training_role(array['admin', 'formador']));
create policy training_documents_read_published on public.training_documents
  for select to authenticated
  using (
    status = 'published'
    and public.has_training_role(array['asesor'])
  );

create policy document_chunks_manage on public.document_chunks
  for all to authenticated
  using (public.has_training_role(array['admin', 'formador']))
  with check (public.has_training_role(array['admin', 'formador']));

create policy training_lessons_manage on public.training_lessons
  for all to authenticated
  using (public.has_training_role(array['admin', 'formador']))
  with check (public.has_training_role(array['admin', 'formador']));
create policy training_lessons_read_published on public.training_lessons
  for select to authenticated
  using (
    public.has_training_role(array['asesor'])
    and exists (
      select 1
      from public.training_documents d
      where d.id = training_lessons.document_id
        and d.status = 'published'
    )
  );

create policy training_quizzes_manage on public.training_quizzes
  for all to authenticated
  using (public.has_training_role(array['admin', 'formador']))
  with check (public.has_training_role(array['admin', 'formador']));

create policy training_storage_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'training-materials'
    and public.has_training_role(array['admin', 'formador'])
  );
create policy training_storage_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'training-materials'
    and public.has_training_role(array['admin', 'formador'])
  );
create policy training_storage_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'training-materials'
    and public.has_training_role(array['admin', 'formador'])
  )
  with check (
    bucket_id = 'training-materials'
    and public.has_training_role(array['admin', 'formador'])
  );
create policy training_storage_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'training-materials'
    and public.has_training_role(array['admin', 'formador'])
  );

create function public.match_document_chunks(
  query_embedding extensions.vector(1536),
  match_count integer,
  filter_document_id uuid
)
returns table (
  id uuid,
  document_id uuid,
  chunk_index integer,
  section_title text,
  content text,
  metadata jsonb,
  similarity real
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  can_manage boolean;
begin
  can_manage := public.has_training_role(array['admin', 'formador']);
  if not can_manage
     and not public.has_training_role(array['asesor']) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;

  return query
  select
    c.id,
    c.document_id,
    c.chunk_index,
    c.section_title,
    c.content,
    c.metadata,
    (1 - (c.embedding <=> query_embedding))::real
  from public.document_chunks c
  join public.training_documents d on d.id = c.document_id
  where (filter_document_id is null or c.document_id = filter_document_id)
    and (can_manage or d.status = 'published')
  order by c.embedding <=> query_embedding
  limit least(greatest(coalesce(match_count, 1), 1), 50);
end;
$$;

create function public.training_get_curriculum(target_document_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  can_manage boolean;
  document_row public.training_documents%rowtype;
begin
  can_manage := public.has_training_role(array['admin', 'formador']);
  if not can_manage
     and not public.has_training_role(array['asesor']) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;

  select d.* into document_row
  from public.training_documents d
  where d.id = target_document_id
    and (can_manage or d.status = 'published');

  if not found then
    raise exception using errcode = 'P0002', message = 'Material no encontrado';
  end if;

  return jsonb_build_object(
    'document', jsonb_build_object(
      'id', document_row.id,
      'createdBy', document_row.created_by,
      'title', document_row.title,
      'description', document_row.description,
      'campaign', document_row.campaign,
      'errorMessage', document_row.error_message,
      'fileName', document_row.file_name,
      'mimeType', document_row.mime_type,
      'fileSize', document_row.file_size,
      'status', document_row.status,
      'createdAt', document_row.created_at,
      'updatedAt', document_row.updated_at
    ),
    'lessons', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', l.id,
          'lessonOrder', l.lesson_order,
          'title', l.title,
          'summary', l.summary,
          'mentorScript', l.mentor_script,
          'keyPoints', l.key_points,
          'criticalErrors', l.critical_errors,
          'checkpointQuestion', case
            when can_manage then l.checkpoint_question
            else jsonb_build_object(
              'question', l.checkpoint_question -> 'question',
              'options', l.checkpoint_question -> 'options'
            )
          end,
          'estimatedMinutes', l.estimated_minutes,
          'createdAt', l.created_at
        ) order by l.lesson_order)
      from public.training_lessons l
      where l.document_id = document_row.id
    ), '[]'::jsonb),
    'quizzes', coalesce((
      select jsonb_agg(
          jsonb_build_object(
            'id', q.id,
            'lessonId', q.lesson_id,
            'question', q.question,
            'options', q.options,
            'difficulty', q.difficulty,
            'createdAt', q.created_at
          ) ||
          case
            when can_manage then jsonb_build_object(
              'correctIndex', q.correct_index,
              'explanation', q.explanation
            )
            else '{}'::jsonb
          end
        order by q.created_at, q.id
      )
      from public.training_quizzes q
      where q.document_id = document_row.id
    ), '[]'::jsonb)
  );
end;
$$;

create function public.training_submit_quiz(
  target_quiz_id uuid,
  selected_index integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  can_manage boolean;
  quiz_row public.training_quizzes%rowtype;
begin
  can_manage := public.has_training_role(array['admin', 'formador']);
  if not can_manage
     and not public.has_training_role(array['asesor']) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;

  select q.* into quiz_row
  from public.training_quizzes q
  join public.training_documents d on d.id = q.document_id
  where q.id = target_quiz_id
    and (can_manage or d.status = 'published');

  if not found then
    raise exception using errcode = 'P0002', message = 'Evaluación no encontrada';
  end if;
  if selected_index is null
     or selected_index < 0
     or selected_index >= jsonb_array_length(quiz_row.options) then
    raise exception using errcode = '22023', message = 'Respuesta inválida';
  end if;

  return jsonb_build_object(
    'is_correct', selected_index = quiz_row.correct_index,
    'correct_index', quiz_row.correct_index,
    'explanation', quiz_row.explanation
  );
end;
$$;

create function public.training_submit_checkpoint(
  target_lesson_id uuid,
  selected_index integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  can_manage boolean;
  checkpoint jsonb;
  correct_index integer;
begin
  can_manage := public.has_training_role(array['admin', 'formador']);
  if not can_manage
     and not public.has_training_role(array['asesor']) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;

  select l.checkpoint_question
    into checkpoint
  from public.training_lessons l
  join public.training_documents d on d.id = l.document_id
  where l.id = target_lesson_id
    and (can_manage or d.status = 'published');

  if not found then
    raise exception using errcode = 'P0002', message = 'Lección no encontrada';
  end if;
  correct_index := (checkpoint ->> 'correctIndex')::integer;
  if selected_index is null
     or selected_index < 0
     or selected_index >= jsonb_array_length(checkpoint -> 'options') then
    raise exception using errcode = '22023', message = 'Respuesta inválida';
  end if;

  return jsonb_build_object(
    'is_correct', selected_index = correct_index,
    'correct_index', correct_index,
    'expected_answer', checkpoint -> 'expectedAnswer',
    'feedback', checkpoint -> 'feedback'
  );
end;
$$;

create function public.training_replace_ingestion(
  target_document_id uuid,
  input_chunks jsonb,
  input_lessons jsonb,
  input_quizzes jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_training_role(array['admin', 'formador']) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;
  if jsonb_typeof(input_chunks) is distinct from 'array'
     or coalesce(jsonb_array_length(input_chunks), 0) not between 1 and 2000
     or jsonb_typeof(input_lessons) is distinct from 'array'
     or coalesce(jsonb_array_length(input_lessons), 0) not between 3 and 8
     or jsonb_typeof(input_quizzes) is distinct from 'array'
     or coalesce(jsonb_array_length(input_quizzes), 0) not between 3 and 50 then
    raise exception using errcode = '22023', message = 'Ingesta inválida';
  end if;
  if not exists (
    select 1
    from public.training_documents d
    where d.id = target_document_id
      and d.status = 'processing'
  ) then
    raise exception using errcode = 'P0002', message = 'Material no encontrado';
  end if;

  delete from public.training_quizzes
  where document_id = target_document_id;
  delete from public.training_lessons
  where document_id = target_document_id;
  delete from public.document_chunks
  where document_id = target_document_id;

  insert into public.document_chunks (
    document_id, chunk_index, section_title, content, embedding, metadata
  )
  select
    target_document_id,
    (chunk ->> 'chunk_index')::integer,
    nullif(chunk ->> 'section_title', ''),
    chunk ->> 'content',
    (chunk ->> 'embedding')::extensions.vector,
    coalesce(chunk -> 'metadata', '{}'::jsonb)
  from jsonb_array_elements(input_chunks) as chunks(chunk);

  insert into public.training_lessons (
    document_id,
    lesson_order,
    title,
    summary,
    mentor_script,
    key_points,
    critical_errors,
    checkpoint_question,
    estimated_minutes
  )
  select
    target_document_id,
    (lesson ->> 'lesson_order')::integer,
    lesson ->> 'title',
    lesson ->> 'summary',
    lesson ->> 'mentor_script',
    lesson -> 'key_points',
    lesson -> 'critical_errors',
    lesson -> 'checkpoint_question',
    (lesson ->> 'estimated_minutes')::integer
  from jsonb_array_elements(input_lessons) as lessons(lesson);

  insert into public.training_quizzes (
    document_id,
    lesson_id,
    question,
    options,
    correct_index,
    explanation,
    difficulty
  )
  select
    target_document_id,
    l.id,
    quiz ->> 'question',
    quiz -> 'options',
    (quiz ->> 'correct_index')::integer,
    quiz ->> 'explanation',
    quiz ->> 'difficulty'
  from jsonb_array_elements(input_quizzes) as quizzes(quiz)
  join public.training_lessons l
    on l.document_id = target_document_id
   and l.lesson_order = (quiz ->> 'lesson_order')::integer;

  update public.training_documents
  set status = 'ready', error_message = null
  where id = target_document_id;
end;
$$;

revoke all on function public.match_document_chunks(
  extensions.vector, integer, uuid
) from public, anon;
revoke all on function public.training_get_curriculum(uuid)
  from public, anon;
revoke all on function public.training_submit_quiz(uuid, integer)
  from public, anon;
revoke all on function public.training_submit_checkpoint(uuid, integer)
  from public, anon;
revoke all on function public.training_replace_ingestion(
  uuid, jsonb, jsonb, jsonb
) from public, anon;
grant execute on function public.match_document_chunks(
  extensions.vector, integer, uuid
) to authenticated;
grant execute on function public.training_get_curriculum(uuid)
  to authenticated;
grant execute on function public.training_submit_quiz(uuid, integer)
  to authenticated;
grant execute on function public.training_submit_checkpoint(uuid, integer)
  to authenticated;
grant execute on function public.training_replace_ingestion(
  uuid, jsonb, jsonb, jsonb
) to authenticated;

commit;
