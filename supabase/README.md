# PostgreSQL — reconciliación del esquema compartido

## Estado

El usuario compartió el SQL de sus tablas `profiles`, `roles` y `user_roles`,
y comunicó haber ejecutado manualmente el endurecimiento posterior.
**El agente no ha verificado ni modificado el proyecto remoto.** La clave
publicable del backend no permite inspeccionar todo el catálogo ni ejecutar DDL.

El repositorio ahora reproduce esos dos scripts y los prueba en PostgreSQL 16
temporal, con una simulación mínima de Auth. Se retiró la migración local
anterior que usaba `profiles.role` y `display_name`: no correspondía al esquema
que el usuario creó. Aquella migración solo había sido aplicada en clusters
desechables de prueba, no en un entorno compartido conocido.

**No ejecutar estas migraciones de creación en el proyecto existente.** Primero
debe verificarse su estado y reconciliarse el historial de migraciones.

## Modelo conservado

```text
auth.users.id UUID
       │ 1:1
public.profiles
  id UUID PK/FK → auth.users.id ON DELETE CASCADE
  first_name TEXT NULL
  last_name TEXT NULL
  avatar_url TEXT NULL
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
       │ 1:N
public.user_roles
  user_id UUID FK → profiles.id ON DELETE CASCADE
  role_id INTEGER FK → roles.id ON DELETE RESTRICT
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now()
  PK (user_id, role_id)
       │ N:1
public.roles
  id INTEGER GENERATED ALWAYS AS IDENTITY PK
  name VARCHAR(50) NOT NULL UNIQUE
  description TEXT NULL
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
```

Los roles iniciales son `admin` y `user`. Sus IDs no están codificados en el
backend ni en el trigger: se busca el rol predeterminado por nombre.
La PK compuesta permite **varios roles por usuario**; no se añade la restricción
de un único rol porque el usuario no la ha aprobado. No se presupone una
jerarquía implícita entre roles: cada operación aplica sus roles permitidos en
el backend y sus políticas RLS correspondientes.

La separación evita duplicar descripciones y asignaciones en el perfil.
No introduce multi-tenancy ni duplica email o contraseña de Supabase Auth.
La PK de `user_roles` ya cubre consultas por `user_id`; el índice adicional
`idx_user_roles_role_id` cubre la otra FK.

Los materiales publicados se asignan a asesores mediante
`training_document_assignments` (asesor, material, formador que concede el
acceso y fecha). La migración `20261211000000_training_document_assignments.sql`
limita cada asignación a materiales publicados creados por ese formador y hace
que los asesores solo puedan consultar materiales asignados. Las métricas del
formador cuentan sus materiales, el total de asesores y sus quizzes generados.
Las respuestas de quizzes finales se guardan por asesor y pregunta para calcular
los pendientes; volver a responder actualiza el intento existente. Esta función
requiere aplicar `20261211010000_training_quiz_progress.sql`.

## Historial local

1. `migrations/20261204000000_initial_profiles_roles.sql`: baseline semánticamente
   equivalente al SQL original compartido, con sus tres tablas, roles iniciales,
   funciones públicas, triggers, RLS y permisos de solo lectura.
2. `migrations/20261204010000_harden_profiles_roles.sql`: ajuste equivalente al
   SQL que el usuario indica haber ejecutado después. Mueve funciones internas
   y habilita edición del perfil propio por columna.
3. `migrations/20261204020000_backend_sessions.sql`: nueva tabla privada,
   grupo técnico sin login y comprobador de sesión nativa para la fase 5.
   **No se ha aplicado al remoto** y no corresponde al SQL manual anterior.

Cada script usa una transacción. Los conflictos detienen la aplicación en vez
de ocultarse con `IF NOT EXISTS`. El historial es para entornos nuevos y pruebas
locales, no para volver a crear tablas existentes.

### Adopción del remoto existente (pendiente)

El SQL manual no registra automáticamente versiones en el historial de la CLI.
Por ello no se debe usar `supabase db push`, `db reset` ni marcar versiones como
aplicadas sin:

1. Revisar el esquema real, grants, políticas, funciones, triggers y el historial.
2. Compararlo con ambos archivos, sin asumir equivalencia por nombres de tablas.
3. Resolver cualquier diferencia mediante una migración revisada y disponer de
   respaldo/recuperación.
4. Con autorización explícita, registrar únicamente las versiones realmente
   equivalentes mediante las herramientas oficiales.

No se han ejecutado ninguno de esos pasos sobre el proyecto alojado. En
`verification/schema.sql` se conservan consultas **solo de lectura** para que el
usuario pueda ejecutarlas en SQL Editor y compartir los resultados. No prueban
por sí mismas el comportamiento HTTP ni JWT.

## Triggers y datos de presentación

`on_auth_user_created` conserva su referencia a
`app_private.handle_new_user()` tras `ALTER FUNCTION ... SET SCHEMA`.
La función, `SECURITY DEFINER` y con `search_path = ''`, crea perfil y asignación
`user` dentro de la misma transacción que inserta la identidad.
No utiliza `role` de metadata para autorizar a nadie.

Se conserva el comportamiento original que copia `given_name`, `family_name`
y `avatar_url`. Son datos no confiables de presentación, no permisos.
El esquema compartido **no limita sus longitudes ni valida la URL**. No se
añaden esas restricciones sin acordarlas y revisar datos existentes. El backend
no debe descargar un avatar desde una URL arbitraria y el frontend debe escapar
su contenido. Los endpoints de edición de perfiles todavía no existen.

`app_private.handle_updated_at()` es `SECURITY INVOKER`, con `search_path = ''`,
y asigna `now()` a `NEW.updated_at`. Se conserva el reloj transaccional original,
no se cambia a `clock_timestamp()` silenciosamente.

Las funciones son `CREATE FUNCTION ... RETURNS trigger`, no procedimientos ni
RPC públicas. Tienen revocado EXECUTE y el esquema interno no tiene USAGE para
clientes. `app_private` debe permanecer fuera de los esquemas de la Data API.
Un fallo en el trigger puede bloquear registros; hace falta probar también con
el stack oficial de Supabase antes de abrir registro al público.

### Identidades previas

El SQL original no incluye backfill. Una identidad creada **antes** del trigger
puede no tener perfil ni roles. La prueba incluye ese caso para documentarlo,
no para corregirlo mediante asignaciones automáticas no autorizadas.
Si existen esas identidades en el remoto, habrá que revisar y aprobar una
migración de datos independiente; nunca asignar admin por metadata.

## Grants y RLS del modelo de identidad

| Actor | Perfiles | Catálogo roles | Asignaciones |
| --- | --- | --- | --- |
| `anon` | Sin acceso | Sin acceso | Sin acceso |
| `authenticated` | Leer/editar solo el propio | Leer | Leer solo las propias |
| Admin de aplicación | Igual por ahora | Leer | Leer solo las propias |

Para contenido formativo, el formador gestiona permisos únicamente sobre sus
materiales publicados. El asesor solo lee el material, módulos y evaluaciones
que tenga asignados; retirar el permiso bloquea también el acceso posterior.

En las tablas de identidad, la única escritura concedida a clientes es
`UPDATE(first_name, last_name, avatar_url)` de su perfil. No se permite cambiar
UUID o timestamps, ni insertar o borrar perfiles. Tampoco escribir en `roles`
o `user_roles`. No se confía en el rol de aplicación enviado en metadata.
RLS y los grants por columna son controles complementarios.

`service_role` es privilegiado y puede omitir RLS; el backend no usa esa clave.
El SQL compartido no revoca sus grants de tabla potencialmente heredados y la
reconciliación no modifica esa decisión. Sí se revocan sus permisos directos
de acceso al esquema/funciones internas según el endurecimiento compartido.

## Pruebas locales

Desde `backend/`:

```bash
npm run test:db
```

Requiere Node 24, Linux y binarios PostgreSQL 16 en
`/usr/lib/postgresql/16/bin`. Puede indicarse otra ruta:

```bash
npm run test:db -- /ruta/a/postgresql/bin
```

No ejecutar con `sudo`. El runner crea un cluster en un directorio privado de
`/tmp/opencode`, sin TCP ni `.env`. Simula roles, Auth y grants automáticos;
aplica las migraciones y ejecuta `tests/profiles.sql` y `tests/sessions.sql`. Las aserciones verifican
las tres tablas, FKs, PK compuesta, catálogo, triggers trasladados, acceso
propio/ajeno, metadata administrativa manipulada y permisos de escritura.
Los fixtures se revierten y se elimina solo el cluster de esa ejecución.
También se ejecuta el servicio de sesiones con dos pools PostgreSQL independientes
y proveedor Auth simulado para verificar conflictos, rollback y revocación.

**Nunca aplicar `tests/support/bootstrap.sql` al remoto:** sustituye componentes
de Auth únicamente para el cluster desechable.
La suite no comprueba GoTrue, JWT, email/OAuth, Data API ni configuración remota.
Una interrupción externa forzada puede requerir limpiar el cluster manualmente.

## Tipos generados y siguiente fase

`database.types.ts` oficial sigue pendiente: no están instaladas la CLI ni Docker.
No se sustituye introspección real por tipos manuales presentados como generados.
Al disponer de un stack local oficial, se aplicarán las migraciones allí y se
generarán los tipos del esquema `public` para `createClient<Database>`.

La fase 5 utiliza PostgreSQL para sesiones BFF cifradas y coordinación por fila.
No añade Redis ni una clave administrativa de Supabase. La cuenta de conexión,
migración alojada y verificación real siguen pendientes: consultar
[backend/docs/sessions.md](../backend/docs/sessions.md). No aplicar archivos
`tests/support/session-fixtures.sql` al remoto: crea un login sin contraseña
exclusivamente para el socket privado del cluster temporal.

## Referencias

- [Datos de usuarios y triggers](https://supabase.com/docs/guides/auth/managing-user-data)
- [RLS y grants](https://supabase.com/docs/guides/database/postgres/row-level-security)
- [Tipos generados](https://supabase.com/docs/guides/api/rest/generating-types)
- [Sesiones y reutilización de refresh tokens](https://supabase.com/docs/guides/auth/sessions)
