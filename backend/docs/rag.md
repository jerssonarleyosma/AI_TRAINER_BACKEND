# RAG por documento — Supabase/pgvector + OpenAI

## Estado y alcance

Implementación preparada localmente. No se aplicó SQL remoto, no se cambió
Vercel, no se modificó el frontend ni se hicieron llamadas reales a OpenAI.
`RAG_ENABLED=false` por defecto: evita abrir una función de pago antes de
validar la base y los permisos. No cambia `AUTH_PRODUCTION_MODE`, Origin,
cookies, CSRF ni la configuración de login.

El usuario confirmó en Supabase: pgvector 0.8.2 en esquema `extensions`,
`public.document_chunks.embedding` de tipo `vector(1536)` y la función
`public.match_document_chunks(extensions.vector, integer, uuid)`. Su SQL
completo y `has_training_role` fueron suministrados para la revisión. Los
privilegios consultados: authenticated puede ejecutar y anon no.

**No se inventa una baseline de entrenamiento:** esas tablas/funciones fueron
creadas fuera de las migraciones locales. El parche está separado en
`supabase/patches/20261209000000_fix_match_document_chunks.sql` y no lo aplica
el runner general de migraciones. Solo califica las dos operaciones `<=>`
como `OPERATOR(extensions.<=>)`; conserva reglas de acceso, firma,
SECURITY DEFINER y search_path vacío. CREATE OR REPLACE conserva propietario
y privilegios existentes. No crea tablas, extensiones, usuarios ni índices.

## Flujo

1. Autenticar la cookie opaca existente; validar Origin y CSRF del POST.
2. Validar UUID y body estricto. El cliente no decide contexto, modelo, top-k,
   umbral, roles ni otros documentos.
3. Consumir presupuesto compartido en PostgreSQL, usando UUID del usuario.
4. Consultar roles actuales y visibilidad del documento usando el JWT del
   usuario. Un asesor solo consulta publicados; admin/formador puede consultar
   ready y published. Otros estados devuelven 409 para gestores y 404 para
   asesores, antes de pagar por embeddings. Un rol ajeno recibe 403.
5. Crear un embedding de la pregunta con `text-embedding-3-small`, 1536
   dimensiones, el mismo modelo del proceso de ingesta.
6. Llamar a la RPC con JWT de usuario, `filter_document_id` obligatorio y
   `match_count=4`. No se usa la cuenta técnica de sesiones para leer el contenido
   ni una clave administrativa. Verificar también en backend que cada resultado
   pertenezca al UUID solicitado.
7. Filtrar similitud coseno menor a 0.35, duplicados y texto vacío. El umbral es
   inicial, no una garantía estadística: calibrarlo con preguntas reales.
8. Enviar a OpenAI solo pregunta y hasta cuatro fragmentos, de máximo 3000
   caracteres cada uno, como datos no confiables. Instruir al modelo a usar solo
   evidencia y rechazar instrucciones incrustadas en el manual/pregunta.
9. Validar JSON y comprobar que las referencias son IDs de los fragmentos
   suministrados. No basta con que el modelo diga que la respuesta es correcta.
   Sin evidencia o con supported=false devolver un mensaje fijo sin referencias.

## Contrato frontend

```http
POST /api/training/documents/:id/questions
Content-Type: application/json
X-CSRF-Token: <token actual del navegador>
```

El navegador usa el proxy del frontend, `credentials: 'include'` y su Origin
normal; JavaScript no debe establecer ni falsificar Origin.

Body:

```json
{
  "question": "¿Qué debo hacer antes de modificar los datos del cliente?"
}
```

Respuesta:

```json
{
  "success": true,
  "data": {
    "documentId": "20000000-0000-4000-8000-000000000001",
    "status": "answered",
    "answer": "Debes verificar la identidad del cliente.",
    "sources": [
      {
        "chunkId": "30000000-0000-4000-8000-000000000001",
        "documentId": "20000000-0000-4000-8000-000000000001",
        "chunkIndex": 0,
        "sectionTitle": "Identidad del cliente",
        "excerpt": "Antes de modificar datos, verifica la identidad del cliente.",
        "similarity": 0.8
      }
    ]
  },
  "message": "Consulta del material completada"
}
```

Sin evidencia suficiente: HTTP 200, `status="insufficient_context"`, respuesta
fija y `sources=[]`. Sin resultados relevantes se evita la segunda llamada
de generación, pero el embedding de la pregunta sí consume API.

Errores principales: 401 sesión; 403 Origin/CSRF/rol/acceso RPC; 404 documento
no disponible; 409 material todavía no procesado; 422 entrada inválida;
429 `RAG_RATE_LIMITED` con Retry-After; 503 `RAG_NOT_READY` si deshabilitado;
503 DB/límite indisponible; 502 respuesta inválida o error de OpenAI.
El formato de errores sigue siendo el estándar del backend.

Renderizar answer y excerpt como texto, o Markdown sanitizado; nunca HTML
sin sanitizar. No exponer API key, JWT, embeddings ni cuerpo crudo del proveedor.
Las referencias corresponden a fragmentos y secciones: no inventan números
de página, ya que la ingesta actual no conserva esa información.

## Consumo, concurrencia y límites

- Pregunta de 3 a 2000 caracteres después de trim.
- Hasta 4 resultados y 12000 caracteres de contexto, más pregunta e instrucciones.
  Los caracteres no son una medición exacta de tokens.
- Respuesta OpenAI limitada a 700 tokens y validada a máximo 4000 caracteres.
- Deadline de embedding: 15 s; búsqueda/lectura Supabase: 6 s por solicitud;
  generación: 20 s. No hay reintentos automáticos de operaciones facturables.
- 10 preguntas por usuario por minuto y 60 globales por minuto, en PostgreSQL
  compartido. Se reutiliza `app_private.login_rate_limits` con propósito HMAC
  `rag`, separado de `login`: no requiere otra tabla ni ampliar permisos.
  Ante fallo del contador se rechaza, sin fallback en memoria.
- Una solicitud rechazada por cuota no llama a OpenAI; una aceptada consume
  presupuesto aunque luego no encuentre información o falle el proveedor.
- Los límites son para este endpoint; no establecen un presupuesto mensual
  monetario ni limitan la ingesta de cursos existente. Revisar también límites
  de gasto del proveedor y planificar limpieza de buckets expirados.
- El contexto y la respuesta no se guardan en un historial ni se comparten
  entre usuarios. Este endpoint es una pregunta independiente por solicitud.

## Autorización: límites explícitos

La política actual no asigna cursos por persona/campaña: un asesor puede
consultar cualquier publicado. El endpoint acota cada pregunta a un documento,
pero no convierte ese documento en una asignación autorizada exclusiva.
No afirmar aislamiento entre empresas, campañas o tenants sin añadir esas reglas.

La RPC usa SECURITY DEFINER y no se debe asumir que RLS la limita
automáticamente. Conserva las comprobaciones explícitas de roles/publicación.
El frontend no necesita acceso directo a la RPC; el backend la invoca con
el JWT validado del usuario.

Referencias válidas y prompt defensivo ayudan, pero no prueban que todas las
afirmaciones sean verdaderas ni eliminan la inyección de prompt. No se conceden
herramientas al modelo. Revisar con preguntas conocidas, preguntas fuera de
tema y documentos adversariales antes de abrir a usuarios reales.

## Activación, por fases y con autorización

1. Revisar el parche SQL y respaldo/definición vigente de la función. Solicitar
   aprobación separada antes de ejecutarlo en el proyecto remoto.
2. Aplicar **solo el parche**, con el propietario autorizado en SQL Editor.
   No ejecutar otra vez las migraciones de perfiles, sesiones o límites.
3. Confirmar que existen chunks con embeddings del mismo modelo/dimensión.
   No basta que exista la columna vector para saber qué modelo la llenó.
4. Probar en un entorno autorizado la RPC con JWT de asesor/gestor: un documento
   publicado, uno ready, uno ajeno al filtro, sin rol y sin sesión.
5. Desplegar código manteniendo RAG_ENABLED=false. Confirmar health y login.
6. Configurar AI_PROVIDER=openai, AI_API_KEY y AI_MODEL compatible con salida
   JSON Schema, más SESSION_* para el contador compartido. No poner claves en
   frontend ni compartirlas por chat. Mantener el modelo de embeddings existente.
7. Con aprobación, RAG_ENABLED=true en el entorno de pruebas y redeploy. Hacer
   preguntas reales autorizadas; estas sí consumen API. Probar sin evidencia,
   referencias, 429, CSRF/Origin y rechazo de contenido no publicado.
8. Integrar el frontend en su repositorio independiente. Producción solo tras
   aceptar los resultados. Rollback: RAG_ENABLED=false y redeploy; no borra
   documentos ni modifica sesiones.

Las pruebas unitarias/integración usan Supabase/OpenAI simulados, sin red.
`test:db` valida los contadores compartidos y su separación entre login/RAG en
PostgreSQL temporal. El parche pgvector requiere prueba separada con extensión
real; no se reemplaza vector por un simulador para afirmar que funciona.
