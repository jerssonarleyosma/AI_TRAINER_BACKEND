begin;

create table public.training_document_assignments (
  advisor_id uuid not null references auth.users (id) on delete cascade,
  document_id uuid not null
    references public.training_documents (id) on delete cascade,
  assigned_by uuid not null references auth.users (id) on delete restrict,
  assigned_at timestamptz not null default now(),
  primary key (advisor_id, document_id)
);

create index idx_training_document_assignments_document
  on public.training_document_assignments (document_id);

alter table public.training_document_assignments enable row level security;
revoke all on table public.training_document_assignments
  from public, anon, authenticated;
grant select, insert, delete
  on table public.training_document_assignments to authenticated;

create function public.training_document_owned_by_current_formador(
  target_document_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.has_training_role(array['formador'])
    and exists (
      select 1
      from public.training_documents d
      where d.id = target_document_id
        and d.created_by = auth.uid()
    );
$$;

create function public.training_document_assigned_to_current_user(
  target_document_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.training_document_assignments a
    where a.document_id = target_document_id
      and a.advisor_id = auth.uid()
  );
$$;

create function public.training_assignment_target_valid(
  target_advisor_id uuid,
  target_document_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.training_document_owned_by_current_formador(target_document_id)
    and exists (
      select 1
      from public.training_documents d
      where d.id = target_document_id
        and d.status = 'published'
    )
    and exists (
      select 1
      from public.user_roles ur
      join public.roles r on r.id = ur.role_id
      where ur.user_id = target_advisor_id
        and r.name = 'asesor'
    );
$$;

create policy training_document_assignments_read on
  public.training_document_assignments
  for select to authenticated
  using (
    advisor_id = (select auth.uid())
    or public.training_document_owned_by_current_formador(document_id)
  );

create policy training_document_assignments_insert on
  public.training_document_assignments
  for insert to authenticated
  with check (
    assigned_by = (select auth.uid())
    and public.training_assignment_target_valid(advisor_id, document_id)
  );

create policy training_document_assignments_delete on
  public.training_document_assignments
  for delete to authenticated
  using (
    public.training_document_owned_by_current_formador(document_id)
  );

drop policy training_documents_read_published
  on public.training_documents;
create policy training_documents_read_assigned on public.training_documents
  for select to authenticated
  using (
    status = 'published'
    and public.has_training_role(array['asesor'])
    and public.training_document_assigned_to_current_user(id)
  );

drop policy training_lessons_read_published
  on public.training_lessons;
create policy training_lessons_read_assigned on public.training_lessons
  for select to authenticated
  using (
    public.has_training_role(array['asesor'])
    and exists (
      select 1
      from public.training_documents d
      where d.id = training_lessons.document_id
        and d.status = 'published'
        and public.training_document_assigned_to_current_user(d.id)
    )
  );

create or replace function public.training_formador_assignment_directory()
returns table (
  advisor_id uuid,
  first_name text,
  last_name text,
  document_id uuid,
  document_title text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_training_role(array['formador']) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;

  return query
  with advisors as (
    select p.id, p.first_name, p.last_name
    from public.user_roles ur
    join public.roles r on r.id = ur.role_id
    join public.profiles p on p.id = ur.user_id
    where r.name = 'asesor'
  ),
  own_assignments as (
    select a.advisor_id, d.id as document_id, d.title as document_title
    from public.training_document_assignments a
    join public.training_documents d on d.id = a.document_id
    where d.created_by = auth.uid()
      and d.status = 'published'
  )
  select
    a.id,
    a.first_name,
    a.last_name,
    oa.document_id,
    oa.document_title
  from advisors a
  left join own_assignments oa on oa.advisor_id = a.id
  order by lower(concat_ws(' ', a.first_name, a.last_name)), oa.document_title;
end;
$$;

create or replace function public.training_formador_dashboard_summary()
returns table (
  material_count bigint,
  advisor_count bigint,
  quiz_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_training_role(array['formador']) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;

  return query
  select
    (
      select count(*)
      from public.training_documents d
      where d.created_by = auth.uid()
        and d.status <> 'error'
    ),
    (
      select count(distinct ur.user_id)
      from public.user_roles ur
      join public.roles r on r.id = ur.role_id
      where r.name = 'asesor'
    ),
    (
      select count(*)
      from public.training_quizzes q
      join public.training_documents d on d.id = q.document_id
      where d.created_by = auth.uid()
    );
end;
$$;

create or replace function public.match_document_chunks(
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
    and (
      can_manage
      or (
        d.status = 'published'
        and exists (
          select 1
          from public.training_document_assignments a
          where a.document_id = d.id
            and a.advisor_id = auth.uid()
        )
      )
    )
  order by c.embedding <=> query_embedding
  limit least(greatest(coalesce(match_count, 1), 1), 50);
end;
$$;

create or replace function public.training_get_curriculum(target_document_id uuid)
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
    and (
      can_manage
      or (
        d.status = 'published'
        and exists (
          select 1
          from public.training_document_assignments a
          where a.document_id = d.id
            and a.advisor_id = auth.uid()
        )
      )
    );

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

create or replace function public.training_submit_quiz(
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
    and (
      can_manage
      or (
        d.status = 'published'
        and exists (
          select 1
          from public.training_document_assignments a
          where a.document_id = d.id
            and a.advisor_id = auth.uid()
        )
      )
    );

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

create or replace function public.training_submit_checkpoint(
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

  select l.checkpoint_question into checkpoint
  from public.training_lessons l
  join public.training_documents d on d.id = l.document_id
  where l.id = target_lesson_id
    and (
      can_manage
      or (
        d.status = 'published'
        and exists (
          select 1
          from public.training_document_assignments a
          where a.document_id = d.id
            and a.advisor_id = auth.uid()
        )
      )
    );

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

revoke all on function public.training_formador_assignment_directory()
  from public, anon;
revoke all on function public.training_formador_dashboard_summary()
  from public, anon;
revoke all on function public.training_document_owned_by_current_formador(uuid)
  from public, anon;
revoke all on function public.training_document_assigned_to_current_user(uuid)
  from public, anon;
revoke all on function public.training_assignment_target_valid(uuid, uuid)
  from public, anon;
grant execute on function public.training_formador_assignment_directory()
  to authenticated;
grant execute on function public.training_formador_dashboard_summary()
  to authenticated;
grant execute on function public.training_document_owned_by_current_formador(uuid)
  to authenticated;
grant execute on function public.training_document_assigned_to_current_user(uuid)
  to authenticated;
grant execute on function public.training_assignment_target_valid(uuid, uuid)
  to authenticated;

commit;
