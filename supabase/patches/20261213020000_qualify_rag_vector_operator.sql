-- Corrección independiente de los parches de exámenes; no los requiere.
-- Ejecutar desde el editor SQL de Supabase como propietario autorizado.
-- No usar el parche antiguo 20261209000000: omite las asignaciones actuales.
-- Conserva el cuerpo vigente salvo las dos referencias al operador vectorial.
-- CREATE OR REPLACE conserva propietario, firma y permisos de la función.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '15s';

do $patch$
declare
  target_function regprocedure;
  definition text;
  occurrences integer;
begin
  target_function := to_regprocedure(
    'public.match_document_chunks(extensions.vector,integer,uuid)'
  );
  if target_function is null then
    raise exception 'No existe la firma esperada de match_document_chunks; detener y revisar';
  end if;

  definition := pg_get_functiondef(target_function);
  select count(*) into occurrences
  from regexp_matches(definition, '\s+<=>\s+', 'g');

  if occurrences = 0 then
    select count(*) into occurrences
    from regexp_matches(definition, 'OPERATOR\(extensions\.<=>\)', 'gi');
    if occurrences = 2 then
      raise notice 'El operador ya está calificado; no se modifica la función';
      return;
    end if;
    raise exception 'La definición cambió; detener y revisar';
  end if;
  if occurrences <> 2 then
    raise exception 'Se esperaban exactamente dos operadores sin esquema; detener y revisar';
  end if;

  -- No modifica reglas de publicación/asignación, RLS, auth ni search_path.
  definition := regexp_replace(
    definition, '\s+<=>\s+', ' OPERATOR(extensions.<=>) ', 'g'
  );
  execute definition;
end;
$patch$;

commit;
