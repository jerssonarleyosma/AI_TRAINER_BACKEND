# Diagnóstico y validación de generación IA — cambios locales, sin desplegar

## Qué sabemos del incidente

El navegador mostró HTTP 502 con `AI_PROVIDER_ERROR` al hacer POST
`/api/training/documents/:id/process`. Ese código no identifica la causa:
puede representar un fallo del proveedor, de embeddings, de JSON o de la
validación pedagógica. No demuestra que haya que cambiar la clave o comprar
saldo. El frontend no debe afirmar exclusivamente “clave, modelo o cuota”
para ese código genérico.

No se recuperó el cuerpo original ni una respuesta del modelo de esa petición.
No se afirma haber reproducido la causa del incidente real. Las pruebas de
esta ampliación usan respuestas simuladas y ningún documento real.

Posteriormente el usuario compartió un log local real:
`generation_schema_invalid`, `examMode=true`, con rechazos `custom` en
`quizzes.0`, `.1`, `.2`, `.4`, `.5` y `.6`. Eso confirma que en esa petición
hubo JSON parseable pero preguntas incompatibles con las reglas de examen.
No identifica cuál de las reglas cruzadas falló en cada pregunta. No se
conservó el contenido generado, por lo que no se atribuye una causa más
específica a esa petición retrospectivamente.

## Ajuste del contrato de preguntas

Antes, el JSON Schema enviado a OpenAI permitía cualquier combinación de tipo,
cantidad de opciones e índices y campos abiertos vacíos. Zod sí rechazaba las
combinaciones incompatibles. Se sustituyó esa forma genérica por cuatro
variantes `anyOf` anidadas en `quizzes.items`, manteniendo la raíz de la
respuesta como objeto y cada variante con campos requeridos y sin extras:

- Selección única: 2–8 opciones y exactamente un índice.
- Selección múltiple: 2–8 opciones y 2–8 índices.
- Verdadero/falso: dos opciones con etiquetas permitidas y un índice entre 0–1.
- Abierta: arrays de opciones/índices vacíos y referencia/rúbrica no vacías.
- Límites de longitud, tiempo 15–3600 y lessonOrder 1–8 explícitos.

Las instrucciones refuerzan índices desde cero, unicidad, rango relativo,
orden exacto `["Verdadero","Falso"]` y ejemplos de forma ficticios, sin copiar
esos ejemplos como contenido del manual. No se añaden reintentos ni se aumenta
el presupuesto de tokens.

El esquema no sustituye la validación de negocio: unicidad de índices, rango
relativo a las opciones concretas, orden de etiquetas V/F y texto no vacío
tras trim siguen comprobándose en backend y SQL. No se usaron keywords de
tuplas ni `uniqueItems` para depender de soporte no confirmado del proveedor.
Las variantes se probaron con el conversor JSON Schema de Zod; eso valida el
contrato local, no la compatibilidad de un modelo remoto concreto.

## Diagnóstico añadido

`OpenAiTrainingAiService` emite `training_ai_failed` mediante el logger
inyectado de la aplicación. Se conserva el contrato público de errores y el
mensaje genérico de errores 5xx.

| aiStage                     | Significado                                                                 |
| --------------------------- | --------------------------------------------------------------------------- |
| provider_transport_failed   | La petición falló o venció sin respuesta HTTP válida                        |
| provider_http_rejected      | OpenAI respondió un HTTP no exitoso; incluye upstreamStatus                 |
| provider_json_invalid       | El cuerpo HTTP exitoso no contiene JSON válido                              |
| embeddings_request_failed   | Fallo inesperado del adaptador de embeddings                                |
| embeddings_response_invalid | Forma o cantidad de embeddings incorrecta                                   |
| embeddings_vector_invalid   | Índices o dimensiones de vectores incorrectos                               |
| generation_response_invalid | Falta la estructura de completion o contenido                               |
| generation_refused          | Refusal explícito sin contenido o filtro de contenido                       |
| generation_truncated        | finish_reason=length; salida incompleta, incluso si el JSON puede parsearse |
| generation_json_invalid     | El contenido del modelo no puede parsearse como JSON                        |
| generation_schema_invalid   | JSON válido que incumple el contrato pedagógico/examen                      |

Para fallos de esquema se registran como máximo 8 incidencias, con código de
validación y una ruta limitada a nombres de campos permitidos e índices.
Las reglas cruzadas distinguen orden duplicado, referencias a lecciones
inexistentes y ausencia de los cuatro tipos de pregunta.

Las reglas de cada pregunta incluyen ahora `field` preciso y un `rule`
perteneciente a una lista cerrada. No se registran valores de las soluciones:

| rule                           | Qué incumple                                |
| ------------------------------ | ------------------------------------------- |
| single_correct_index_count     | Selección única sin exactamente un índice   |
| multiple_correct_indices_count | Selección múltiple con menos de dos índices |
| correct_indices_unique         | Índices duplicados                          |
| correct_index_in_options       | Índice fuera de las opciones disponibles    |
| closed_options_count           | Menos de dos opciones en una cerrada        |
| true_false_correct_index_count | V/F sin exactamente un índice               |
| true_false_options_order       | Etiquetas u orden V/F incorrectos           |
| open_options_empty             | Abierta con opciones                        |
| open_indices_empty             | Abierta con índices correctos               |
| open_reference_required        | Falta referencia en abierta                 |
| open_rubric_required           | Falta rúbrica en abierta                    |

Los mensajes y parámetros de Zod siguen sin emitirse crudos. Un `params.rule`
desconocido se descarta. Cada defecto se rechaza, no se reescriben respuestas
para hacer pasar el esquema. El contrato HTTP exitoso y `AI_PROVIDER_ERROR`
se mantienen.

Ejemplo **simulado**, no diagnóstico confirmado del incidente:

```json
{
  "event": "training_ai_failed",
  "aiStage": "generation_schema_invalid",
  "aiEndpoint": "chat/completions",
  "examMode": true,
  "validationIssues": [{ "field": "quizzes.questionType", "code": "custom" }]
}
```

No se registran claves, cabeceras, cookies, modelos configurados, nombres de
documento, IDs de usuarios, texto fuente, preguntas, soluciones, vectores,
respuestas del proveedor, mensajes de Zod ni nombres desconocidos que genere
el modelo. `finish_reason` se compara con valores conocidos; no se emite crudo.

## Qué no cambia

- No hay reintentos automáticos ni llamadas facturables adicionales.
- No se cambian modelos ni límites de tokens. Solo se refuerzan el esquema de
  preguntas del examen y sus instrucciones, sin cambiar el formato exitoso
  consumido por la ingesta v2. El modo legacy conserva su esquema e instrucciones.
- No se relajan las validaciones ni se inventan respuestas o tiempos.
- Un resultado truncado se rechaza aunque parezca un JSON válido; no se guarda
  como clase completa silenciosamente.
- No se ejecuta SQL ni se cambian Auth, RLS, CSRF, flags o configuración Vercel.
- Este cambio local necesita aprobación de despliegue antes de aparecer en logs
  de Vercel.

## Siguiente diagnóstico autorizado

1. Autorizar y desplegar esta versión manteniendo las variables actuales.
2. El usuario puede reintentar una vez el procesamiento del documento fallido,
   sin volver a subirlo. Ese reintento sí puede consumir OpenAI.
3. Consultar Runtime Logs del proyecto **backend**, filtrando por
   `training_ai_failed` y la hora de la petición. No es el proyecto frontend.
4. Compartir solo el evento saneado; no exportar cuerpos, credenciales, cookies
   o documentos.
5. Corregir la causa observada y añadir una prueba de regresión. No asumir que
   aumentar tokens, cambiar claves o regenerar todos los cursos sea necesario.
