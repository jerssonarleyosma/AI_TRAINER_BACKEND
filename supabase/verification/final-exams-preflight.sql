-- SOLO LECTURA. Revisión del Supabase compartido del 14-12-2026.
-- Ejecutar ANTES del primer parche, no entre parches ni después de instalarlos.
-- No es instalador, respaldo ni activación. No lee usuarios/respuestas.
-- Los fingerprints detectan cambios: si falla, revisar; NO eliminar los checks.
begin read only;
set local search_path = pg_catalog;
set local statement_timeout = '15s';

do $preflight$
declare expected record; actual_oid oid; actual_hash text; target oid;
begin
  if not exists (
    select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'vector' and e.extversion = '0.8.2' and n.nspname = 'extensions'
  ) then raise exception 'Cambió pgvector respecto al entorno revisado; detener'; end if;
  if not exists(select 1 from pg_namespace where nspname = 'app_private')
    or (select count(*) from pg_roles where rolname in
      ('anon','authenticated','service_role','backend_session_worker')) <> 4
  then raise exception 'Faltan esquema o roles requeridos; detener'; end if;

  if exists (
    select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'app_private' and c.relname like 'exam_%'
  ) or exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'public' and
      (p.proname like 'training_exam_%' or p.proname = 'training_assert_chat_allowed'))
      or (n.nspname = 'app_private' and
        (p.proname like 'exam_%' or p.proname like 'legacy_training_%'
          or p.proname = 'legacy_match_document_chunks'))
  ) then raise exception 'Hay objetos de exámenes o instalación parcial; no reaplicar'; end if;

  for expected in select * from (values
    ('has_training_role','allowed_roles text[]','6224e1410cc4634cb42053e659ca065f'),
    ('match_document_chunks','query_embedding extensions.vector, match_count integer, filter_document_id uuid','e346276469c3723ce06c136730d302b3'),
    ('training_get_curriculum','target_document_id uuid','3c906ebdb4f8740887b3f7e47274e574'),
    ('training_replace_ingestion','target_document_id uuid, input_chunks jsonb, input_lessons jsonb, input_quizzes jsonb','a3c84a5ce81feaf74e90c600136763f8'),
    ('training_submit_checkpoint','target_lesson_id uuid, selected_index integer','a34fb9a38a506aecca9843434ef34f05'),
    ('training_submit_quiz','target_quiz_id uuid, selected_index integer','fea43e762b87f900afdc904eab055e3b'),
    ('training_document_assigned_to_current_user','target_document_id uuid','0f47e530da51371de8a2bcc9f830453e'),
    ('training_document_owned_by_current_formador','target_document_id uuid','489ad30bf1df3f563ff8d0a5901c68e3'),
    ('training_assignment_target_valid','target_advisor_id uuid, target_document_id uuid','1496caa668d13a8f7a0cbfc7aa2de8a3')
  ) as manifest(name, arguments, fingerprint)
  loop
    if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname=expected.name) <> 1
    then raise exception 'Falta función o hay sobrecargas: %', expected.name; end if;
    select p.oid, md5(pg_get_functiondef(p.oid)) into actual_oid, actual_hash
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname=expected.name
      and pg_get_function_identity_arguments(p.oid)=expected.arguments;
    if actual_hash is distinct from expected.fingerprint then
      raise exception 'Cambió la definición revisada de %; detener', expected.name;
    end if;
    if not has_function_privilege('authenticated',actual_oid,'EXECUTE')
      or has_function_privilege('anon',actual_oid,'EXECUTE')
    then raise exception 'Cambió el acceso a %; detener', expected.name; end if;
  end loop;

  -- Tipos/columnas requeridos por los tres parches; no accede a las filas.
  for expected in select * from (values
    ('training_documents','id','uuid'),
    ('training_documents','title','text'),
    ('training_documents','created_by','uuid'),
    ('training_documents','status','text'),
    ('training_documents','error_message','text'),
    ('training_lessons','id','uuid'),
    ('training_lessons','document_id','uuid'),
    ('training_lessons','checkpoint_question','jsonb'),
    ('training_lessons','lesson_order','integer'),
    ('training_lessons','title','text'),
    ('training_lessons','summary','text'),
    ('training_lessons','mentor_script','text'),
    ('training_lessons','key_points','jsonb'),
    ('training_lessons','critical_errors','jsonb'),
    ('training_lessons','estimated_minutes','integer'),
    ('training_quizzes','id','uuid'),
    ('training_quizzes','document_id','uuid'),
    ('training_quizzes','lesson_id','uuid'),
    ('training_quizzes','question','text'),
    ('training_quizzes','options','jsonb'),
    ('training_quizzes','correct_index','integer'),
    ('training_quizzes','explanation','text'),
    ('training_quizzes','difficulty','text'),
    ('training_quizzes','created_at','timestamp with time zone'),
    ('training_quiz_submissions','advisor_id','uuid'),
    ('training_quiz_submissions','quiz_id','uuid'),
    ('training_quiz_submissions','selected_index','integer'),
    ('training_quiz_submissions','is_correct','boolean'),
    ('training_quiz_submissions','submitted_at','timestamp with time zone'),
    ('training_document_assignments','advisor_id','uuid'),
    ('training_document_assignments','document_id','uuid'),
    ('document_chunks','id','uuid'),
    ('document_chunks','document_id','uuid'),
    ('document_chunks','chunk_index','integer'),
    ('document_chunks','section_title','text'),
    ('document_chunks','content','text'),
    ('document_chunks','embedding','extensions.vector(1536)'),
    ('document_chunks','metadata','jsonb')
  ) as required(table_name,column_name,column_type)
  loop
    if not exists (
      select 1 from pg_attribute a join pg_class c on c.oid=a.attrelid
      join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relname=expected.table_name
        and a.attname=expected.column_name and a.attnum>0 and not a.attisdropped
        and format_type(a.atttypid,a.atttypmod)=expected.column_type
    ) then raise exception 'Columna requerida distinta: %.%',expected.table_name,expected.column_name; end if;
  end loop;

  if exists (
    select 1 from pg_attribute a join pg_class c on c.oid=a.attrelid
    join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and a.attnum>0 and not a.attisdropped and (
      (c.relname='training_quizzes' and a.attname in
        ('question_type','duration_seconds','correct_indices','reference_answer','rubric'))
      or (c.relname='training_quiz_submissions' and a.attname in
        ('id','attempt_id','question_id','response','revision','reviewed_by',
         'reviewed_at','review_feedback','legacy_snapshot'))
    )
  ) then raise exception 'Hay columnas de exámenes preexistentes; revisar instalación parcial'; end if;

  for expected in select * from (values
    ('training_quizzes','training_quizzes_options_check',
      'CHECK (((jsonb_typeof(options) = ''array''::text) AND ((jsonb_array_length(options) >= 2) AND (jsonb_array_length(options) <= 8))))'),
    ('training_quiz_submissions','training_quiz_submissions_pkey','PRIMARY KEY (advisor_id, quiz_id)'),
    ('training_quiz_submissions','training_quiz_submissions_quiz_id_fkey',
      'FOREIGN KEY (quiz_id) REFERENCES public.training_quizzes(id) ON DELETE CASCADE')
  ) as required(table_name,constraint_name,definition)
  loop
    if not exists (
      select 1 from pg_constraint k join pg_class c on c.oid=k.conrelid
      join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relname=expected.table_name
        and k.conname=expected.constraint_name
        and pg_get_constraintdef(k.oid)=expected.definition
    ) then raise exception 'Restricción incompatible: %',expected.constraint_name; end if;
  end loop;
  select c.oid into target from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname='training_quiz_submissions';
  if exists(select 1 from pg_constraint where contype='f' and confrelid=target)
  then raise exception 'Hay FKs externas a submissions; revisar antes de cambiar su PK'; end if;

  for target in select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname in
      ('training_documents','training_lessons','training_quizzes',
       'training_quiz_submissions','training_document_assignments','document_chunks')
  loop
    if not (select relrowsecurity from pg_class where oid=target) then
      raise exception 'RLS no está activo en %',target::regclass;
    end if;
  end loop;
  select c.oid into target from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname='training_quizzes';
  if has_any_column_privilege('authenticated',target,'SELECT') then
    raise exception 'Cambió lectura directa del banco; revisar protección de soluciones';
  end if;
  select c.oid into target from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname='training_lessons';
  if exists(select 1 from pg_attribute where attrelid=target and attnum>0
    and not attisdropped and attname<>'id'
    and has_column_privilege('authenticated',target,attnum,'SELECT'))
  then raise exception 'Cambió lectura directa de lecciones; revisar protección de checkpoints'; end if;
  raise notice 'PRECHECK estructural correcto; sin modificaciones. Falta validar datos y aprobar instalación.';
end;
$preflight$;
rollback;
