# Ingesta local: flujo de examen y diagnóstico de guardado

## Desfase encontrado

Después de habilitar el motor en el Supabase compartido, la configuración local
no contenía `EXAMS_ENABLED`; por defecto se interpretaba como `false`.
Así se pedía generación legacy y se llamaba a `training_replace_ingestion`.
Con SQL activo esa RPC responde `P0001 / FINAL_EXAM_REQUIRED`.

Se reprodujo ese rechazo con el parche real en PostgreSQL temporal local y
se añadió su aserción a `scripts/test-exam-integrations.ts`. Esto demuestra
el defecto de configuración, **no recupera la excepción original** de una
petición anterior.

Se añadió `EXAMS_ENABLED=true` únicamente a `backend/.env`, archivo privado
ignorado por Git, sin imprimir ni cambiar sus otros valores. Las variables
de producción no se modificaron en esta fase.
El siguiente proceso local debe leer ese valor. Si el servidor que ya estaba
abierto no se reinició por watch, reiniciarlo antes de reintentar.

## Diagnóstico seguro de base de datos

`SupabaseTrainingRepository` usa el logger inyectado y emite:

```json
{
  "event": "training_database_failed",
  "trainingDatabaseStage": "replace_ingestion",
  "trainingRpc": "training_replace_ingestion",
  "examMode": false,
  "trainingDatabaseCode": "P0001",
  "trainingDatabaseReason": "FINAL_EXAM_REQUIRED"
}
```

Ese ejemplo corresponde al escenario reproducido con datos ficticios. No
debe presentarse como el log recuperado del incidente original.

Se distinguen:

- `start_processing` / `processing_validation`: actualización o contrato
  del documento al iniciar el proceso.
- `replace_ingestion`: RPC de persistencia. Incluye el nombre estático exacto
  de la RPC seleccionada y el modo de examen.
- `mark_processing_error`: fallo al marcar un proceso fallido.
- `get_curriculum` / `curriculum_validation`: fallo al consultar o validar
  el currículo después del guardado.

Solo se registran códigos SQL/PostgREST y motivos de una lista permitida.
Códigos desconocidos se convierten en `UNCLASSIFIED`, mensajes desconocidos
en `OTHER`. No se registran messages/details/hints crudos, tokens, claves,
vectores, URLs, IDs, nombres de documento, preguntas o soluciones.

La incompatibilidad conocida legacy/SQL activo devuelve ahora HTTP 409
`FINAL_EXAM_REQUIRED`, en vez de ocultarla bajo un 503 genérico de base de datos.
`EXAMS_DISABLED` de SQL devuelve 503 `EXAMS_NOT_READY`. Los demás fallos
mantienen el contrato genérico de base de datos.

Si falla tanto IA/guardado como la actualización del estado a `error`, se
conserva el error original y se registra aparte el fallo secundario. No se
declara éxito ni se reinicia el documento automáticamente; podría seguir en
`processing` y necesitar una revisión autorizada de estado.

## Validaciones y límites

- `tests/unit/training-ingestion-flow.test.ts` recorre extracción de un texto
  ficticio, validación real del adaptador IA, mapeo de cuatro tipos, envío por
  RPC v2 y validación del currículo.
- Toda la red de esa prueba está simulada. Incluye rechazo legacy, permisos,
  constraints, caché de esquema, SQL apagado y error secundario de estado.
- El runner SQL temporal prueba los tres parches con pgvector 0.8.7, incluida
  la ingesta mixta y el rechazo real de la RPC antigua cuando SQL está activo.
- Ninguna de esas pruebas usa credenciales, documentos o filas reales de
  Supabase. No se llamó a OpenAI ni se reprocesó un documento compartido.

El error `AI_PROVIDER_ERROR` observado en Vercel es distinto y **su causa
todavía no está confirmada**. El diagnóstico de `training-ai-diagnostics.md`
está preparado localmente, pero requiere despliegue aprobado y una petición
real autorizada para obtener la etapa concreta. No cambiar claves, relajar
validaciones o aumentar tokens basándose solo en el mensaje del frontend.
