# Examen final — preparación, no activación de producción

> Estado posterior: el usuario aplicó los tres parches en el Supabase compartido
> y el backend se desplegó primero desactivado. Posteriormente se habilitó con
> autorización; los tiempos deben configurarse desde el formador.
> Ver [verificación del despliegue y activación](exam-deployment.md).

> Ampliación local posterior: ver [checkpoints y duración previa](exam-checkpoints.md).
> Añade un tercer parche manual, probado solo en un cluster temporal local, que incorpora checkpoints,
> configuración de sus tiempos, preview e impide consultar currículo durante examen.
> Las validaciones SQL históricas descritas aquí cubren los dos parches originales.
> El resultado de la prueba adicional del tercer parche está en ese documento.

## Qué se implementa

- Una evaluación con todas las preguntas del curso publicado y asignado.
- Intentos ilimitados; un solo intento activo por asesor, incluso entre cursos,
  pestañas, sesiones e instancias de Vercel.
- Selección única, selección múltiple exacta (sin parcial), verdadero/falso y
  abierta. Cada pregunta vale un punto.
- Tiempo de examen = suma de `duration_seconds` de sus preguntas. Reloj del
  servidor; snapshot al inicio. No se usa `estimated_minutes` de las lecciones.
- Se guardan respuestas antes de entregar mediante autosave con revisión
  optimista. El examen no acepta una nota ni `isCorrect` enviados por el asesor.
- Al entregar, cerradas se corrigen en PostgreSQL. Abiertas contestadas quedan
  pendientes. No respondidas, incluidas abiertas vacías, cuentan como incorrectas.
- La IA solo sugiere por acción explícita del revisor. Guardar su sugerencia
  **no actualiza la nota, is_correct ni el estado**.
- Formador creador del curso o administrador confirma/rechaza; nadie puede
  revisar su propio intento, incluso si tiene varios roles.
- Sin respuestas pendientes se calcula
  `round(greatest(1, 10 * aciertos / total), 2)`, entre 1 y 10.
- La nota principal es la mejor de intentos finalizados; empates favorecen el
  intento iniciado más recientemente, mediante secuencia única del servidor.
- Historial paginado (50 por página). No se borran ni fusionan intentos iguales.

## Estados, vencimiento y cierre del navegador

`in_progress -> pending_review -> graded`, o directamente `graded` si no quedan
abiertas contestadas sin revisar. Una confirmación humana finalizada es
inmutable por estos endpoints; no hay reapertura silenciosa de notas.

Cerrar una pestaña no termina ni reinicia el examen. El bloqueo persiste hasta
entrega o vencimiento. No existe un temporizador residente de Node: cada operación
de guardar/leer/iniciar/entregar y el guard de chat materializan los vencimientos.
El listado del formador también cierra vencidos de la página consultada.
Por tanto, una fila puede conservar `in_progress` en reposo tras vencer, hasta
la siguiente operación autorizada; el plazo se comprueba por reloj SQL, no por
el texto del estado que pudiera tener cacheado el navegador.

Una respuesta que llega después del plazo no se guarda. Save devuelve
`{saved:false, reason:"EXAM_CLOSED"}` sin lanzar un error SQL que revertiría
el cierre automático. Leer de nuevo el intento para ver su estado.
El frontend debe enviar autosave periódicamente: datos nunca enviados al
servidor no pueden recuperarse automáticamente al cerrar/vencer.

## Datos y compatibilidad

Los parches no son una baseline ni los ejecuta el runner normal contra remoto.
Presuponen el esquema suministrado por el usuario.

1. `supabase/patches/20261213000000_final_exams.sql`: columnas de tipo/tiempo/
   solución en el banco, motor, permisos e historial.
2. `supabase/patches/20261213010000_final_exam_integrations.sql`: wrappers para
   funciones vigentes, bloqueo RAG/checkpoints y nueva ingesta.

No se borran respuestas anteriores. `training_quiz_submissions` recibe PK UUID;
la unicidad antigua advisor/quiz se conserva para filas legacy. Las nuevas filas
tienen `quiz_id=NULL` y enlazan a un snapshot privado de la pregunta y su intento:
no se pierden por CASCADE al reprocesar el banco. El quiz legacy usa SET NULL al
borrarse, conservando una copia de la pregunta. No se presentan las respuestas
legacy como exámenes históricos que nunca existieron.

Preguntas actuales conservan tipo single_choice y duración NULL: **el formador
debe configurar duración y definición antes de habilitar un examen de ese curso**.
No se inventan tiempos ni se regeneran automáticamente cursos existentes.
Cambiar una pregunta no modifica los snapshots ni las notas anteriores.

Los snapshots, sugerencias, auditoría e intentos están en app_private, sin acceso
directo para anon/authenticated/service_role ni cuenta técnica de sesiones.
Se usan funciones SECURITY DEFINER con search_path vacío y comprobaciones
explícitas. La cuenta PostgreSQL de sesiones no obtiene permisos nuevos sobre
exámenes: solo se reutiliza el contador existente para limitar sugerencias.

Las funciones actuales se mueven a nombres privados `legacy_*`, se revoca su
EXECUTE a clientes y se crean fachadas públicas. Se mantienen sus comprobaciones
de asignaciones: no sustituirlas por el antiguo parche RAG sin asignación.
El operador vectorial sin esquema se califica como OPERATOR(extensions.<=>).

El listado antiguo de pendientes por quiz no representa intentos finales.
El frontend nuevo debe usar `/exams/attempts` y sus estados, no inferir una nota
con métricas legacy del dashboard.

## API — base `/api/training/exams`

Todas requieren sesión. POST/PATCH/PUT requieren Origin exacto, JSON y CSRF
actual. Cookies HttpOnly y proxy existentes, sin JWT ni claves en frontend.

| Método/ruta                                 | Body / resultado                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------- |
| POST `/documents/:id/start`                 | `{}` -> intento y preguntas sin soluciones                                      |
| GET `/attempts?before=SECUENCIA`            | Historia propia o revisable, 50 filas; siguiente cursor = último sequenceNumber |
| GET `/attempts/:id`                         | Intento, preguntas y respuestas; rúbricas solo para revisor autorizado          |
| PATCH `/attempts/:id/questions/:questionId` | `{answer, expectedRevision}`                                                    |
| POST `/attempts/:id/submit`                 | `{}` -> estado final o pendiente; idempotente                                   |
| PUT `/questions/:id`                        | Definición completa del banco; solo creador formador o admin                    |
| POST `/submissions/:id/ai-suggestion`       | `{}` -> sugerencia guardada, NO confirmación                                    |
| POST `/submissions/:id/review`              | `{isCorrect, feedback, expectedRevision, suggestionId?}` -> confirmación humana |

Definición de pregunta para PUT:

```json
{
  "questionType": "single_choice",
  "question": "¿Qué hacer primero?",
  "options": ["Verificar identidad", "Modificar datos"],
  "correctIndices": [0],
  "referenceAnswer": "",
  "rubric": "",
  "explanation": "Primero se verifica la identidad.",
  "difficulty": "basico",
  "durationSeconds": 60
}
```

Para multiple_choice, dos o más índices correctos distintos. Para true_false,
options exactamente `["Verdadero","Falso"]` y un índice correcto. Para open_text,
options y correctIndices vacíos, referenceAnswer y rubric no vacíos.

Respuestas guardadas (el tipo se valida contra el snapshot en PostgreSQL):

```json
{ "answer": { "selectedIndices": [0] }, "expectedRevision": 0 }
```

Multiple usa varios índices distintos. Verdadero/falso:
`{"answer":{"value":true},"expectedRevision":0}`. Abierta:
`{"answer":{"text":"Mi explicación"},"expectedRevision":0}`.
`answer:null` limpia una respuesta mientras el intento siga activo.
La respuesta del save contiene la nueva revision. Ante 409
EXAM_REVISION_CONFLICT, recargar sin sobrescribir lo que guardó otra pestaña.

No enviar soluciones al asesor durante el examen. Tras entrega, verá
isCorrect de las cerradas; cuando todo esté graded se entregan opciones
correctas y explicaciones. Referencia/rúbrica y sugerencias de abiertas solo
para revisores. Una sugerencia obsoleta o una confirmación duplicada no cambia
la nota; se rechaza y el formador debe actualizar la vista.

Errores: 401 sesión; 403 rol/Origin/CSRF; 404 intento/curso/revisión ajenos;
409 EXAM_IN_PROGRESS, REVIEW_CLOSED, EXAM_REVISION_CONFLICT,
EXAM_NOT_CONFIGURED o FINAL_EXAM_REQUIRED; 422 entrada; 503
EXAMS_NOT_READY/EXAMS_UNAVAILABLE; 429 EXAM_AI_RATE_LIMITED con Retry-After.
No hay reintentos automáticos de llamadas facturables.

## Chat y rutas antiguas

Cuando la función SQL está activada, cualquier búsqueda vectorial del asesor
consulta primero su intento activo. No basta ocultar el chat o cambiarle el
document_id. El backend comprueba también antes de pagar embeddings, antes de
generar y antes de devolver el resultado. Otros asesores no quedan bloqueados.

La respuesta ya entregada/copiada antes de comenzar no puede retirarse. Tampoco
se impide usar otra cuenta, apuntes o IA externa. Hay una frontera de red entre
la última comprobación y la recepción del navegador: no se promete borrar datos
ya autorizados/en tránsito ni un sistema de supervisión antifraude.

La ruta de submit individual deja de revelar soluciones cuando se activa el
motor. Checkpoints se bloquean durante el intento activo. El currículo del
asesor ya no entrega el banco final fuera del flujo de examen.

## Activación y respaldo: obligatorios antes de SQL de producción

El usuario aplicó los tres parches desde SQL Editor y el backend actualizado
se desplegó desactivado; ver `exam-deployment.md`. La secuencia siguiente
documenta el procedimiento original, **no debe repetirse sobre la instalación
ya realizada**. Nunca ejecutar fixtures de tests en Supabase real.

1. Respaldo privado del esquema, funciones/ACL y filas afectadas. Comprobar cómo
   restaurarlo antes de continuar; los cambios de PK/nullable/FK no se revierten
   borrando tablas. No subir respaldos con usuarios/respuestas a Git o al chat.
2. Revisión del SQL exacto y ensayo en copia aislada o transacción de pruebas.
   El motor fue probado en PostgreSQL 16 y el segundo parche también se ensayó
   con pgvector real **0.8.7** en un runtime temporal, sin instalar paquetes
   globalmente. Supabase reportó **0.8.2**: no se actualiza la extensión remota.
   El fixture usa las reglas recibidas de rol/asignación, pero reduce campos de
   presentación y la implementación legacy de checkpoint/ingesta. Comparar las
   definiciones vigentes y repetir smoke tests autorizados en el entorno destino.
3. Aplicar core e integraciones en orden, cada uno transaccional, por propietario
   autorizado. No repetir ni mezclar parches anteriores. Si una función cambió
   respecto al esquema revisado, detener y reconciliar, no sobrescribirla.
4. Desplegar con EXAMS_ENABLED=false. Las funciones SQL nuevas también quedan
   disabled. Confirmar health y login.
5. Adaptar y probar frontend: temporizador, autosave, estados pendientes,
   histórico, revisión, referencias de sugerencia, confirmación explícita y
   bloqueo de chat ante 409 EXAM_IN_PROGRESS. No generar confirmaciones desde
   el resultado de la IA. El botón de examen puede mostrarse al finalizar las
   lecciones, pero no se implementa aquí un registro de progreso de lectura.
6. Configurar tiempos de preguntas existentes. Revisar los tiempos propuestos
   por IA antes de publicar material nuevo. La ingesta EXAMS_ENABLED=true
   solicita los cuatro tipos con salida estructurada validada.
7. Con aprobación de activación, comprobar integrations_ready=true y actualizar
   el singleton privado enabled=true desde SQL administrativo. Mantener el
   frontend en mantenimiento de evaluación mientras se completa el cambio.
8. EXAMS_ENABLED=true en Vercel + redeploy. Ambos interruptores deben concordar.
   Probar cuentas reales autorizadas, permisos, expiración entre pestañas,
   preguntas sin responder, IA que se equivoca y formador que la rechaza.
   Estas pruebas de sugerencia/ingesta sí consumen OpenAI.

Rollback de servicio: desactivar EXAMS_ENABLED en backend y desplegar. **No
desactivar a ciegas el guard SQL, no borrar snapshots ni reabrir la RPC antigua**
si ya hay preguntas nuevas o exámenes activos. La consulta RAG SQL seguirá
respetando los intentos hasta su vencimiento. Mientras se corrige puede quedar
la evaluación/ingesta no disponible. Restauración de esquema/datos requiere
un procedimiento separado y el respaldo, no un DROP automático.

## Pruebas

`npm test`: contratos HTTP, schemas, aislamiento de sesión, sugerencia que nunca
confirma, controles CSRF/Origin, bloqueo legacy y guards del RAG. Red externa
simulada: no se cobra OpenAI.

`npm run test:db`: cluster temporal propio, DDL fixture separado del remoto,
pruebas de permisos reales con SET LOCAL ROLE authenticated y claims SQL
ficticios, dos pools concurrentes, expiración, corrección exacta, revisión
humana, empates e historial tras borrar preguntas. No equivale a verificar
JWT reales ni al ensayo del segundo parche con pgvector.

Para ensayar también las integraciones con una distribución de PostgreSQL 16
que tenga pgvector instalado:

```bash
npm run test:db -- /ruta/a/postgresql/16/bin --with-vector
```

El runner crea su propio cluster y elimina solo ese cluster al terminar. Nunca
acepta una URL remota. Se validan ambos parches, ingesta con los cuatro tipos,
similitud vectorial real, filtro de asignación, fachada de currículo, revocación
de acceso a funciones legacy y bloqueos RAG/checkpoint durante el intento.
La ejecución local realizada usó pgvector 0.8.7; no se afirma haber probado
0.8.2 ni la configuración remota exacta.
