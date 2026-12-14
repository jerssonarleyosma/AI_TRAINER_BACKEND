# Checkpoints y duración previa — preparación local, NO activación

Esta ampliación solo se aplicó al cluster temporal local de pruebas, eliminado
al terminar. No se aplicó al Supabase compartido. No habilita flags remotos ni
regenera preguntas, fragmentos, embeddings o lecciones. No modifica respuestas
legacy ni reconstruye intentos antiguos.

## Por qué aparece EXAMS_NOT_READY

El router rechaza exámenes cuando `EXAMS_ENABLED=false`. Si está activo,
PostgreSQL también exige `app_private.exam_settings.enabled=true` e
`integrations_ready=true`. Tener un frontend terminado no cambia esos controles.
Funciones SQL ausentes o respuestas de contrato inválidas se traducen en
`EXAMS_UNAVAILABLE`, no se simula un examen exitoso.

**Localhost no garantiza aislamiento**: un backend local con URL del Supabase
compartido sigue usando producción. No cambiar `.env` para activar exámenes
hasta verificar que Auth, PostgREST, Storage y conexión PostgreSQL pertenecen al
entorno aislado. No copiar sesiones, hashes, secretos o datos reales a fixtures.

Para probar HTTP con login real se necesita Supabase local o un proyecto de
pruebas independiente, con la baseline formativa vigente, asignaciones,
roles/permisos y los tres parches revisados. El PostgreSQL temporal del runner
prueba SQL con claims ficticios; no reemplaza Auth/PostgREST ni una aplicación
completa con login. Se necesitan cuentas ficticias de formador, asesor asignado,
asesor no asignado y administrador.

## SQL preparado (manual; requiere aprobación antes de ejecutar)

Orden:

1. `supabase/patches/20261213000000_final_exams.sql`
2. `supabase/patches/20261213010000_final_exam_integrations.sql`
3. `supabase/patches/20261214000000_exam_checkpoints_preview.sql`

El tercer parche no es idempotente y exige los dos primeros. Preserva la
fachada de currículo anterior con acceso privado y sustituye solo la entrada
pública por un guard que impide consultar materiales durante un examen activo.
No ejecutar fixtures en Supabase compartido. Comparar definiciones y ACL
vigentes y respaldarlas antes de cualquier aplicación autorizada.

Después de aplicar los tres **en pruebas aisladas**, configurar tiempos y
validar permisos; la habilitación de backend y SQL es un paso separado.
No habilitar el backend nuevo contra solo los dos parches antiguos: esa versión
del inicio todavía excluye checkpoints.

## Selección única compartida por preview e inicio

`app_private.exam_sources` lee:

- Todas las preguntas de `training_quizzes` del documento.
- Checkpoints no vacíos de `training_lessons.checkpoint_question`.

Un checkpoint se adapta a `single_choice` sin generar contenido:

| Definición de examen | Fuente                                       |
| -------------------- | -------------------------------------------- |
| question             | checkpoint.question                          |
| options              | checkpoint.options, manteniendo orden        |
| correctIndices       | [checkpoint.correctIndex]                    |
| explanation          | checkpoint.feedback                          |
| durationSeconds      | configuración privada por lección            |
| difficulty           | basico, etiqueta técnica para el tipo legacy |

No se usa `expectedAnswer` para adivinar o reemplazar `correctIndex`. Validar el
índice comprueba estructura y rango, no demuestra la veracidad pedagógica de la
respuesta. Si falta feedback, enunciado, opciones o índice válido, el examen no
está configurado. El formador debe corregir el contenido mediante la edición de
lecciones existente; el endpoint de tiempos no cambia las soluciones.

No existe un tiempo predeterminado: el formador configura entre 15 y 3600
segundos por checkpoint. Nunca se usa `estimated_minutes`.
Los checkpoints nulos, JSON null o `{}` representan ausencia; otros contenidos
malformados no se descartan silenciosamente, bloquean la preparación.

**Duplicados:** un checkpoint solo se omite cuando existe un single_choice del
banco con exactamente el mismo enunciado, opciones en el mismo orden e índice
correcto. En ese caso cuenta una sola vez con el tiempo del banco. Se conserva
todo el contenido original. No hay comparación difusa ni deduplicación de
preguntas parecidas o de checkpoints de lecciones distintas.

El límite actual de 1–50 preguntas incluye ambas fuentes después de esa regla.
No se trunca a 50 ni se publica una duración parcial. El orden del snapshot es
estable por tipo de fuente e ID; el frontend usa `ordinal` y no debe asumir
que sigue el orden de lectura de las lecciones.

Cada inicio revalida soluciones/tiempos y fija el snapshot de ambas fuentes.
Duración = suma de todos sus `durationSeconds`; vence según el reloj SQL.
Cambiar tiempos, editar o eliminar lecciones después no cambia el intento.
La FK de origen de la lección usa SET NULL; no borra el snapshot.
Se mantienen corrección, nota por backend, revisión humana e historial.

## Contratos nuevos del frontend

Base: `/api/training/exams`. Sesión y proxy existentes. PUT requiere JSON,
Origin y CSRF. No acceso directo a tablas privadas desde el frontend.

### GET `/documents/:id/preview`

Asesor: curso publicado, asignado y no propio. Formador: su curso. Admin: todos.
No crea ni entrega intentos, no bloquea chat ni revela contenido de preguntas.

```json
{
  "success": true,
  "data": {
    "documentId": "20000000-0000-4000-8000-000000000001",
    "ready": true,
    "questionCount": 12,
    "durationSeconds": 900
  },
  "message": "Operación de examen completada"
}
```

HTTP 200 con `ready:false` y `durationSeconds:null` indica configuración
incompleta/inválida o cantidad fuera de 1–50. `questionCount` sigue siendo el
total seleccionado, incluso si excede 50. No mostrar 0 minutos ni sumar tiempos
en cliente para sustituir el dato faltante.
`ready` significa configuración válida, no garantiza que el usuario pueda
iniciar: un intento activo global, publicación o permisos pueden impedirlo.

Un cambio entre preview e inicio puede modificar el total. El preview es
informativo, no reserva preguntas o tiempo. Tras iniciar prevalecen las preguntas
del snapshot y `expiresAt - startedAt`. No se añade `serverNow` en esta fase.

### GET `/documents/:id/checkpoints`

Solo formador propietario/admin. Asesores no reciben estas soluciones.
Sirve para mostrar configuración pendiente sin ocultar contenido legacy inválido.

```json
{
  "success": true,
  "data": {
    "documentId": "20000000-0000-4000-8000-000000000001",
    "checkpoints": [
      {
        "lessonId": "70000000-0000-4000-8000-000000000001",
        "title": "Lección de prueba",
        "checkpoint": {
          "question": "¿Qué palabra declara una constante?",
          "options": ["const", "let"],
          "correctIndex": 0,
          "expectedAnswer": "const",
          "feedback": "const declara una constante."
        },
        "durationSeconds": null,
        "includedInExam": true,
        "valid": false
      }
    ]
  },
  "message": "Operación de examen completada"
}
```

`checkpoint` conserva la forma original y puede estar malformado: tratarlo como
dato legacy y validar antes de renderizar. `includedInExam:false` identifica el
duplicado exacto con el banco; no necesita tiempo propio para el examen.
`valid` valida la definición individual con su tiempo, no el examen completo.
Un duplicado excluido puede tener `valid:false`; no bloquea el total.

### PUT `/lessons/:id/checkpoint`

Solo formador propietario/admin. Body estricto:

```json
{ "durationSeconds": 45 }
```

Devuelve `{success:true,data:null,message:"Operación de examen completada"}`.
No recibe nota, solución, texto ni opciones. Tras guardar, refrescar
configuración y preview. Los endpoints del banco y los de respuestas del
intento mantienen sus contratos anteriores.

Los errores mantienen el contrato: 401 sesión, 403 Origin/CSRF/permisos,
404 recurso ajeno/no disponible, 409 conflicto/EXAM_NOT_CONFIGURED,
422 configuración inválida, 503 EXAMS_NOT_READY/EXAMS_UNAVAILABLE.

## Material y checkpoints durante el examen

El currículo completo y el submit legacy de checkpoints responden
`409 EXAM_IN_PROGRESS` durante un intento activo, incluso en otro curso.
El frontend debe retomar por `/exams/attempts/:id`, no depender de volver a
descargar el currículo. Mostrar este bloqueo sin convertirlo en error genérico.
Tras entrega/vencimiento, el guard permite volver a consultar el material.

Los checkpoints ya pudieron verse/responderse durante las lecciones; no son
preguntas inéditas. No se puede retirar información ya recibida ni impedir IA
externa. Antes de producción hay que auditar también grants/RLS reales de
lectura directa y otras RPC que entreguen lecciones/soluciones: bloquear esta
fachada no permite afirmar que todos los accesos alternativos estén cubiertos.
No desactivar RLS ni modificar políticas a ciegas.

## Pruebas y alcance

Pruebas unitarias/HTTP añadidas: contratos, preview mínimo sin soluciones,
duración pendiente, límites de tiempo, JWT, sesión, flag apagado, CSRF/Origin,
configuración estricta y propagación del bloqueo de currículo.

Se ejecutó `backend/scripts/test-exam-checkpoints.ts` con el runner temporal
con `--with-vector`: suma real en SQL, misma selección al iniciar, índices
inválidos, deduplicación exacta, límite 50, acceso ajeno, ACL privadas, snapshots
ante edición/eliminación, vencimiento y bloqueo de currículo/checkpoints.
**Resultado del 14 de diciembre de 2026: correcto**, incluyendo los tres parches
en orden y las pruebas anteriores de sesiones, motor e integraciones.
La ejecución usó PostgreSQL 16 y pgvector 0.8.7 en un cluster local sin escucha
TCP, sin leer `.env` ni conectarse a Supabase. No requirió corregir el SQL.
El cluster se detuvo y eliminó al terminar.

Esto no equivale a probar Auth/PostgREST reales, la baseline remota exacta ni
pgvector 0.8.2 del Supabase compartido. Antes de aplicar allí se necesita revisar
respaldo, definiciones y permisos vigentes, y obtener aprobación separada.
