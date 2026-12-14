# Revisión de compatibilidad — Supabase compartido, 14-12-2026

## Alcance autorizado y resultado

El usuario decidió continuar sin crear otro respaldo y usar el Supabase actual
como entorno de pruebas compartido. En esta revisión **solo se ejecutaron
consultas de catálogo y un preflight READ ONLY con ROLLBACK**. No se aplicó
ninguno de los tres parches, no se cambiaron filas, ACL, políticas, roles,
autenticación, flags, Storage ni despliegues.

**Preflight estructural: correcto**, repetido tras recibir los resultados del
usuario y antes de entregar el primer parche para aplicación manual.
El usuario compartió los resultados de las comprobaciones en SQL Editor:

| Comprobación                       | Resultado informado |
| ---------------------------------- | ------------------- |
| Documentos                         | 2                   |
| Preguntas del banco                | 13                  |
| Lecciones                          | 14                  |
| Checkpoints                        | 14                  |
| Respuestas legacy incompatibles    | 0                   |
| Preguntas inválidas                | 0                   |
| Checkpoints inválidos              | 0                   |
| Cursos sin preguntas               | 0                   |
| Cursos por encima del límite de 50 | 0                   |

Esto valida estructura de datos, no exactitud pedagógica. El agente no leyó
usuarios, respuestas ni soluciones reales para obtener estos conteos.
Auth/JWT reales y el despliegue nuevo siguen pendientes de probar.

### Confirmado en el esquema actual

- pgvector 0.8.2 en `extensions`, embeddings `vector(1536)`.
- Esquema `app_private` y roles requeridos existentes.
- No existen aún tablas, columnas ni funciones del motor de exámenes.
- Columnas y tipos requeridos por motor, integraciones y checkpoints presentes.
- Restricciones legacy con los nombres esperados; PK de submissions
  `(advisor_id,quiz_id)` y FK al banco con ON DELETE CASCADE, que el motor
  adapta sin borrar respuestas.
- No hay FKs externas que bloqueen el cambio de PK de submissions.
- Las cinco funciones que envuelve el segundo parche tienen exactamente una
  firma y la forma esperada de retorno. Se revisaron sus cuerpos vigentes.
- La ingesta vigente usa ON CONFLICT legacy solo en submit; la unicidad
  advisor/quiz se conserva al añadir la nueva PK.
- RAG, currículo y submits mantienen filtro de curso publicado/asignado.
- La corrección RAG `OPERATOR(extensions.<=>)` ya está aplicada en ambas
  expresiones y se preservará; no volver a aplicar el parche RAG antiguo.
- RLS está activo. El banco no tiene lectura directa para authenticated.
  Lecciones permiten SELECT únicamente sobre `id`; sus soluciones se entregan
  por la fachada autorizada. Submissions no tiene grants directos para clientes.
- Las funciones públicas examinadas permiten EXECUTE a authenticated, no anon.
- Las políticas actuales de documentos, lecciones, quizzes y asignaciones
  no se sustituyen por los parches de exámenes.
- No existen secuencias previas en `app_private`; el REVOKE general del primer
  parche no afectaría secuencias anteriores en el estado inspeccionado.

Se registran fingerprints de funciones en el preflight para detectar deriva:
si cambia una definición antes de instalar, detener y reconciliar, no saltar
el chequeo ni sobrescribir trabajo de compañeros.

## Permisos: alcance aceptado para preparar instalación

El usuario aceptó explícitamente los permisos mínimos de las funciones nuevas
y el cierre de acceso a sus copias internas, conservando las reglas de cursos
y asignaciones. **No se aplicaron cambios de permisos en remoto**: se prepara
la ejecución manual por etapas, no una activación automática.

Los parches preparados sí contienen GRANT/REVOKE de seguridad. No es correcto
presentarlos como un SQL que nunca toca ACL:

- Los endpoints nuevos requieren EXECUTE de authenticated en las RPC públicas
  nuevas, con autorización por rol, propiedad/asignación dentro de SQL.
- Las copias internas de funciones antiguas se trasladan a `app_private` y se
  revoca su EXECUTE a clientes, para impedir saltarse el bloqueo del examen.
  La fachada pública conserva acceso autenticado y las reglas originales.
- Tablas y helpers privados nuevos no son accesibles directamente por clientes.
- Los REVOKE de submissions mantienen el estado actual ya sin acceso directo.

No se pretende ampliar quién puede asignar cursos ni cambiar políticas de
asignación, login, Origin, CSRF o autenticación. No hay que eliminar estos
REVOKE para instalar “sin permisos”: dejar las copias internas accesibles
permitiría saltarse el flujo. El alcance aceptado no autoriza ampliar roles,
dar acceso administrativo al usuario técnico ni desactivar RLS.

## Paso inmediato, sin modificar datos

Desde Supabase SQL Editor con el propietario autorizado:

1. `supabase/verification/final-exams-preflight.sql` — repetir justo antes de
   instalar. Ya pasó mediante la conexión de solo lectura disponible.
2. `supabase/verification/final-exams-data-check.sql` — revisar conteos de
   definiciones y respuestas legacy incompatibles, cursos vacíos o con más de
   50 preguntas. Devuelve solo agregados; no usuarios ni soluciones.

La conexión técnica del backend no tiene SELECT de contenido. No ampliar sus
permisos para esta verificación y no usar sus credenciales como propietario.
La validación de datos se completó según los resultados compartidos por el
usuario en SQL Editor, registrados arriba.
El archivo de conteos se probó aparte en PostgreSQL temporal con datos ficticios,
incluyendo opciones malformadas, índices fraccionarios y respuestas huérfanas.
Ese ensayo no leyó filas del Supabase compartido.

Ambos archivos son READ ONLY, terminan con ROLLBACK y se ejecutan **antes** del
primer parche. Después del primer parche ya no describen la baseline legacy.
Si cualquiera falla, detenerse; no continuar con el instalador.

## Orden preparado para una aplicación posterior aprobada

Mantener `EXAMS_ENABLED=false` durante instalación y no ejecutar migraciones
históricas ni fixtures contra este Supabase:

1. `supabase/patches/20261213000000_final_exams.sql`
2. `supabase/patches/20261213010000_final_exam_integrations.sql`
3. `supabase/patches/20261214000000_exam_checkpoints_preview.sql`

Cada archivo tiene su propia transacción y no es idempotente. Si uno falla,
no repetir los anteriores; identificar cuál se aplicó y revisar el error.
Las copias privadas conservan los cuerpos vigentes, no los fixtures reducidos.
El SQL de ingesta define operaciones para futuros reprocesados, pero aplicar
los parches no ejecuta ingesta, borra cursos ni regenera preguntas.

Los interruptores quedan desactivados. La conexión disponible no tiene
propiedad ni membresía postgres: los parches los debe ejecutar el propietario
autorizado desde SQL Editor, no el usuario técnico de sesiones.

### Primera entrega manual: solo el motor

Abrir `supabase/patches/20261213000000_final_exams.sql`, copiar el archivo
completo a una consulta nueva del SQL Editor y ejecutarlo como propietario.
No ejecutar fragmentos sueltos ni mezclarlo con el parche de corrección RAG.
Este paso cambia el esquema de submissions y conserva sus filas con snapshot;
no elimina cursos, preguntas o respuestas y no activa el examen.

Si termina correctamente, comprobar en una consulta nueva:

```sql
select enabled, integrations_ready
from app_private.exam_settings;
```

El resultado esperado en esta etapa es una sola fila con ambos valores
`false`. Compartir ese resultado antes de avanzar al segundo parche.
Si el primer parche falla, compartir el error completo sin credenciales, no
repetirlo ni ejecutar el siguiente hasta revisar el estado.

Después: desplegar el backend revisado inicialmente desactivado, coordinar
habilitación SQL/backend con el frontend, configurar tiempos desde formador y
comprobar preview antes de permitir inicios. Que el frontend esté publicado no
implica que esta versión del backend esté desplegada.
Sin tiempos de todas las preguntas incluidas el preview devuelve ready=false;
no inventar duraciones ni usar estimated_minutes.

## Pruebas ya realizadas y límites

Los tres parches pasaron juntos en PostgreSQL 16 temporal con pgvector 0.8.7,
fixtures ficticios, permisos, concurrencia, revisión humana, checkpoints,
duración e historial. No equivalen a ejecutar los cuerpos/DDL completos de
este Supabase ni a probar su pgvector 0.8.2 con Auth/PostgREST reales.
La revisión remota actual reduce ese riesgo al comprobar esquema, firmas,
definiciones y ACL sin modificar la base compartida.
