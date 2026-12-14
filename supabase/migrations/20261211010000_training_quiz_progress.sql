begin;

create table public.training_quiz_submissions (
  advisor_id uuid not null references auth.users (id) on delete cascade,
  quiz_id uuid not null
    references public.training_quizzes (id) on delete cascade,
  selected_index integer not null check (selected_index >= 0),
  is_correct boolean not null,
  submitted_at timestamptz not null default now(),
  primary key (advisor_id, quiz_id)
);

create index idx_training_quiz_submissions_quiz_id
  on public.training_quiz_submissions (quiz_id);

alter table public.training_quiz_submissions enable row level security;
revoke all on table public.training_quiz_submissions
  from public, anon, authenticated;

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
  answer_is_correct boolean;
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

  answer_is_correct := selected_index = quiz_row.correct_index;
  if public.has_training_role(array['asesor']) then
    insert into public.training_quiz_submissions (
      advisor_id,
      quiz_id,
      selected_index,
      is_correct
    )
    values (
      auth.uid(),
      quiz_row.id,
      selected_index,
      answer_is_correct
    )
    on conflict (advisor_id, quiz_id) do update
      set selected_index = excluded.selected_index,
          is_correct = excluded.is_correct,
          submitted_at = now();
  end if;

  return jsonb_build_object(
    'is_correct', answer_is_correct,
    'correct_index', quiz_row.correct_index,
    'explanation', quiz_row.explanation
  );
end;
$$;

create function public.training_asesor_dashboard_summary()
returns table (
  material_count bigint,
  pending_quiz_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_training_role(array['asesor']) then
    raise exception using errcode = '42501', message = 'Acceso denegado';
  end if;

  return query
  select
    (
      select count(*)
      from public.training_document_assignments a
      join public.training_documents d on d.id = a.document_id
      where a.advisor_id = auth.uid()
        and d.status = 'published'
    ),
    (
      select count(*)
      from public.training_document_assignments a
      join public.training_documents d on d.id = a.document_id
      join public.training_quizzes q on q.document_id = d.id
      where a.advisor_id = auth.uid()
        and d.status = 'published'
        and not exists (
          select 1
          from public.training_quiz_submissions s
          where s.advisor_id = auth.uid()
            and s.quiz_id = q.id
        )
    );
end;
$$;

revoke all on function public.training_submit_quiz(uuid, integer)
  from public, anon;
revoke all on function public.training_asesor_dashboard_summary()
  from public, anon;
grant execute on function public.training_submit_quiz(uuid, integer)
  to authenticated;
grant execute on function public.training_asesor_dashboard_summary()
  to authenticated;

commit;
