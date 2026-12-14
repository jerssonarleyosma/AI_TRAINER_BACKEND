-- SOLO LECTURA, antes del primer parche. Ejecutar como propietario autorizado.
-- La cuenta técnica de sesiones no puede leer estas tablas: no ampliar sus grants.
-- Devuelve únicamente conteos, nunca usuarios, respuestas, soluciones o documentos.
-- No configura tiempos ni elimina/corrige contenido.
begin read only;
set local search_path = pg_catalog;
set local statement_timeout = '15s';

select
  (select count(*) from public.training_documents) as documents,
  (select count(*) from public.training_quizzes) as quizzes,
  (select count(*) from public.training_lessons) as lessons,
  (select count(*) from public.training_quiz_submissions) as legacy_submissions,
  (select count(*) from public.training_quiz_submissions s
    left join public.training_quizzes q on q.id=s.quiz_id
    where q.id is null or s.advisor_id is null or s.selected_index is null
      or s.is_correct is null) as incompatible_legacy_submissions;

select count(*) as invalid_quiz_definitions
from public.training_quizzes q
where length(btrim(q.question)) not between 1 and 2000
  or length(btrim(q.explanation)) not between 1 and 4000
  or q.difficulty not in ('basico','intermedio','critico')
  or case when jsonb_typeof(q.options) is distinct from 'array' then true
     else jsonb_array_length(q.options) not between 2 and 8
       or q.correct_index is null or q.correct_index<0
       or q.correct_index>=jsonb_array_length(q.options)
       or exists(select 1 from jsonb_array_elements(q.options) x
          where jsonb_typeof(x) is distinct from 'string'
            or length(btrim(x #>> '{}')) not between 1 and 500)
     end;

with checkpoints as (
  select checkpoint_question as cp from public.training_lessons
  where checkpoint_question is not null
    and checkpoint_question not in ('null'::jsonb,'{}'::jsonb)
)
select count(*) as checkpoints,
  count(*) filter(where
    jsonb_typeof(cp) is distinct from 'object'
    or jsonb_typeof(cp->'question') is distinct from 'string'
    or coalesce(length(btrim(cp->>'question')),0) not between 1 and 2000
    or jsonb_typeof(cp->'feedback') is distinct from 'string'
    or coalesce(length(btrim(cp->>'feedback')),0) not between 1 and 4000
    or case when jsonb_typeof(cp->'options') is distinct from 'array' then true
       else jsonb_array_length(cp->'options') not between 2 and 8
         or exists(select 1 from jsonb_array_elements(cp->'options') x
            where jsonb_typeof(x) is distinct from 'string'
              or length(btrim(x #>> '{}')) not between 1 and 500)
       end
    or case
      when jsonb_typeof(cp->'correctIndex') is distinct from 'number'
        or cp->>'correctIndex' !~ '^[0-7]$'
        or jsonb_typeof(cp->'options') is distinct from 'array' then true
      else (cp->>'correctIndex')::integer >= jsonb_array_length(cp->'options')
      end
  ) as invalid_checkpoint_definitions
from checkpoints;

with source_counts as (
  select d.id,
    (select count(*) from public.training_quizzes q where q.document_id=d.id)
    + (select count(*) from public.training_lessons l
      where l.document_id=d.id and l.checkpoint_question is not null
        and l.checkpoint_question not in ('null'::jsonb,'{}'::jsonb)
        and not exists (
          select 1 from public.training_quizzes q where q.document_id=d.id
            and to_jsonb(q.question)=l.checkpoint_question->'question'
            and q.options=l.checkpoint_question->'options'
            and jsonb_build_array(q.correct_index)
              =jsonb_build_array(l.checkpoint_question->'correctIndex')
        )) as total
  from public.training_documents d
)
select count(*) filter(where total=0) as courses_without_questions,
  count(*) filter(where total>50) as courses_above_question_limit
from source_counts;

rollback;
