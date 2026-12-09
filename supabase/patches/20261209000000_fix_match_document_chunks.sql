-- Parche para la función existente compartida por el usuario.
-- NO ejecutar automáticamente ni contra una base sin el esquema formativo.
-- Requiere aprobación separada. Conserva firma, propietario, ACL y reglas de acceso.
begin;

create or replace function public.match_document_chunks(
  query_embedding extensions.vector,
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
as $function$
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
    (1 - (c.embedding OPERATOR(extensions.<=>) query_embedding))::real
  from public.document_chunks c
  join public.training_documents d on d.id = c.document_id
  where (filter_document_id is null or c.document_id = filter_document_id)
    and (can_manage or d.status = 'published')
  order by c.embedding OPERATOR(extensions.<=>) query_embedding
  limit least(greatest(coalesce(match_count, 1), 1), 50);
end;
$function$;

commit;
