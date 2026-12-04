# Sesiones backend — fase 5

## Estado

Para el nuevo alcance de login limitado y la comprobación desde Vercel, consulta
[production-login.md](production-login.md). El bloqueo sigue siendo el valor
por defecto; los pasos remotos requieren aprobación y verificación.

Implementado y probado localmente: `me`, refresh, logout, middleware de
autenticación, coordinación PostgreSQL, cifrado de tokens y aislamiento de la
recuperación. **No se aplicó la nueva migración ni se creó una cuenta técnica
en Supabase remoto.** La fase no equivale a validar el servicio alojado.

`SESSION_DATABASE_URL` y `SESSION_ENCRYPTION_KEY` no se han rellenado en el
`.env` real: faltan credenciales de una cuenta técnica autorizada. Health y CSRF
funcionan sin ellas; login y recuperación verificada fallan cerrados con 503.
No se usa memoria como almacenamiento alternativo.

Las rutas Auth siguen bloqueadas en producción hasta completar rate limiting
distribuido, revisión de correo/confirmación, pruebas con el stack oficial y
preparación del despliegue. No usar `NODE_ENV=development` en Vercel para evitarlo.

## Decisión: cookie opaca estable y tokens cifrados

En lugar de reescribir cookies con access/refresh tokens en cada renovación:

- El navegador recibe una referencia aleatoria `at-session` HttpOnly.
- PostgreSQL guarda un hash del secreto de esa referencia, nunca su valor.
- Los JWT y refresh tokens oficiales se guardan cifrados con AES-256-GCM.
- El cifrado usa nonce aleatorio, etiqueta de autenticación y AAD ligado a la
  fila y propósito. No es un algoritmo de contraseña ni un JWT propio.
- La cookie no cambia durante refresh: una respuesta tardía no puede reinstalar
  tokens viejos ni escribir de nuevo una cookie después del logout.
- La recuperación utiliza otra referencia, `at-recovery`, y propósito distinto
  en la tabla. Trasplantar una referencia de login no autoriza un reset.

Esto es una sesión BFF persistente, no una sesión en memoria de Node. Supabase
continúa siendo el proveedor de identidad, firma JWT, rota refresh tokens y
revoca sus sesiones. El estado backend añade coordinación y revocación local.

Cookies: HttpOnly, sin Domain, `Path=/`, SameSite=Lax y Secure en producción.
Allí se usa `__Host-at-session`. Referencia login: máximo absoluto de 30 días,
sin ampliarlo con cada refresh. Recuperación: hasta 10 minutos, acotados por
el vencimiento del JWT menos 30 segundos. Las cookies heredadas `at-access` y
`at-refresh` se eliminan al iniciar sesión/logout, no se aceptan para autenticar.

`AUTH_COOKIE_SECRET` firma CSRF y el estado de inicio de recuperación;
`SESSION_ENCRYPTION_KEY` cifra los tokens. Deben ser distintas y mantenerse
iguales entre las instancias del mismo entorno.

## Archivos

| Archivo                                                           | Responsabilidad                                                  |
| ----------------------------------------------------------------- | ---------------------------------------------------------------- |
| `src/config/session-database.ts`                                  | Pool técnico pequeño, conexiones limitadas y TLS verificado      |
| `src/repositories/session.repository.ts`                          | Consultas parametrizadas y transacciones de coordinación         |
| `src/services/session.service.ts`                                 | Ciclo de vida, expiración, refresh, logout y reset coordinado    |
| `src/repositories/auth.repository.ts`                             | getClaims/getUser/refresh/signOut oficiales y presupuesto de red |
| `src/types/session.ts`                                            | Interfaces de identidad, almacenamiento y transacción            |
| `src/utils/session-crypto.ts`                                     | Referencias aleatorias, hash y cifrado autenticado               |
| `src/middlewares/authenticate.ts`                                 | Autenticación independiente para recursos protegidos             |
| `src/utils/auth-cookies.ts`                                       | Cookies opacas y contexto de CSRF                                |
| `src/controllers/auth.controller.ts`, `src/routes/auth.routes.ts` | Endpoints y respuestas seguras                                   |
| `supabase/migrations/20261204020000_backend_sessions.sql` (raíz)  | Tabla, permisos y comprobador interno de revocación              |

El pool se comparte solo dentro de una instancia para reutilizar conexiones
técnicas; los clientes de Supabase con contexto de usuario siguen siendo nuevos
por operación. La cuenta técnica **no se utiliza para datos de negocio**.

## Verificación y revocación

`verifyAccessToken` llama a `supabase.auth.getClaims(jwt)` para verificar firma y
expiración mediante JWKS o la verificación remota oficial según el tipo de clave.
Luego exige:

- `iss` del proyecto configurado: `<SUPABASE_URL>/auth/v1`.
- `aud` que incluya `authenticated` y rol PostgreSQL `authenticated`.
- `sub` y `session_id` UUID válidos, `exp` futuro, `iat`/`nbf` coherentes.
- Usuario devuelto por `getUser` con el mismo ID y email confirmado.
- Coincidencia de usuario/sesión con el registro backend.

No se usan roles de aplicación enviados en metadata. `/me` todavía no devuelve
roles/perfil; esas consultas y middlewares de autorización son de la fase 7.
Para dominios personalizados, comprobar el issuer real: no se permite relajar
la comparación ni aceptar un issuer elegido por el cliente.

Además se comprueba que `auth.sessions` siga conteniendo la sesión del usuario
mediante una función SQL privada `SECURITY DEFINER`, con `search_path = ''`.
La cuenta técnica recibe solo EXECUTE sobre ese comprobador, no SELECT sobre
`auth.sessions` ni `auth.users`. La presencia de una fila no sustituye los claims
ni las reglas temporales de Supabase: sus límites de inactividad/lifetime se
aplican al refrescar según el comportamiento oficial.

Logout usa el mecanismo oficial de revocación con scope `local`. El método SDK
`auth.admin.signOut(jwt, 'local')` es el que usa internamente `auth.signOut` para
llamar a `/logout` con ese JWT: **no requiere introducir una clave administrativa**.
Si hace falta, primero renueva el token expirado bajo el mismo bloqueo.
Se revocan los contextos login y recuperación que tenga ese navegador.

El reset conserva `signOut({scope:'global'})` después de `updateUser`, y consume
su contexto backend bajo bloqueo. La pérdida de la sesión nativa hace que otras
referencias BFF de ese usuario dejen de autenticar.

No es una promesa de anulación universal instantánea de todos los JWT: un token
robado puede seguir siendo aceptado por una API externa hasta `exp`, y una
solicitud que ya pasó la comprobación puede estar en curso. Nuestros endpoints
comprueban el estado backend/nativo para cada nueva autenticación.

## Concurrencia y fallos

`refresh`, logout y reset obtienen la fila con `SELECT ... FOR UPDATE NOWAIT`
en una transacción del **mismo cliente PostgreSQL**. El bloqueo pertenece a la
base, no a un mapa local ni a un advisory lock de sesión.

- Otra instancia que compite recibe 409 `SESSION_BUSY` y `Retry-After: 1`.
- Debe reintentar con la misma cookie; no debe borrar sesión ni forzar login.
- Si el JWT ya tiene más de 60 segundos restantes, refresh reutiliza el estado
  persistido. El reintento posterior no consume otro refresh token.
- Si rota, se verifican los nuevos tokens y se cifra/persiste el resultado antes
  de confirmar la transacción. `/refresh` no envía ningún Set-Cookie.
- Logout comparte el bloqueo y solo confirma éxito tras la revocación y commit.
  Si falla transitoriamente, devuelve error sin borrar cookies y permite reintento.
- Los fallos transitorios de Auth/DB son 503, no credenciales inválidas.
- Una sesión nativa revocada o refresh definitivamente inválido deja revocación
  persistente sin tokens en la fila.
- No se renueva silenciosamente desde GET `/me`: si el JWT expiró, devuelve
  401 `ACCESS_TOKEN_EXPIRED`; el cliente debe hacer POST refresh y repetir me.

El pool tiene máximo 1 conexión por instancia, timeout de conexión/cola de 3 s
y consultas de 3 s. La transacción inactiva tiene límite de 30 s.
Las llamadas de cada operación SDK comparten un presupuesto de red de 6 s; los
timeouts se normalizan a indisponibilidad y no a revocación de credenciales.
La implementación mantiene la transacción durante las llamadas Auth: es una
decisión deliberada para simplificar la exclusión, a costa de ocupar conexión y
bloqueo durante unos segundos. Antes de producción debe medirse carga/latencia
y revisar el presupuesto de ejecución de Vercel.

Auth y PostgreSQL no forman una transacción distribuida. Una caída entre rotar
el refresh en Auth y persistirlo puede dejar el anterior almacenado. La tolerancia
oficial de Supabase puede permitir recuperar el token actual; no se promete
recuperación infalible ni semántica exactamente una vez ante fallos físicos.
Se falla cerrado si no es posible verificar/persistir el resultado.
Igualmente, un reset puede haber cambiado la contraseña aunque el paso posterior
falle: iniciar un nuevo flujo, no suponer que el error revierte Auth.

## Configuración técnica (no ejecutada)

### Verificación privada de la conexión configurada

El comando `npm run verify:sessions` no abre una ruta HTTP ni habilita Auth.
Usa el mismo pool y la misma validación de entorno que la aplicación. Exige
`NODE_ENV=production`, valida TLS con certificado verificado y ejecuta consultas
en una transacción de solo lectura: cuenta técnica, permisos, RLS, columnas y
función privada. No recupera filas de usuarios o sesiones ni imprime errores
crudos del driver. No crea cuentas, envía correos o ejecuta migraciones.

Desde `backend/`, con tu propia sesión de Vercel y confirmando que seleccionas
el proyecto **backend** existente:

```bash
npx vercel@latest link
npx vercel@latest env pull .env.vercel-verification --environment=production
npm run verify:sessions
# Tras preparar también la tabla de límites de login:
# npm run verify:sessions -- --login
```

Antes del último comando, revisa localmente que el archivo contiene
`NODE_ENV=production`, el `APP_URL` HTTPS del frontend y las variables de sesiones.
Si falta `NODE_ENV`, agrégalo al archivo local. Si Vercel no permite descargar
un secreto sensible, introdúcelo únicamente en ese archivo local desde tu
gestor de secretos; no lo publiques ni lo pases como argumento de terminal.
El archivo `.env.vercel-verification` ya está excluido de Git por `.env.*`;
no lo adjuntes a capturas ni lo subas al repositorio. Elimínalo cuando termines.

Este comando accede al destino real configurado: ejecútalo solo cuando esté
autorizada esa comprobación de lectura. Se prepara aquí, pero **no se ejecuta
automáticamente** durante build, arranque, health ni pruebas unitarias.

Un resultado correcto desde tu computadora comprueba acceso desde esa red,
**no desde Vercel Functions**. Tampoco demuestra la aplicación efectiva de todas
las políticas RLS, las escrituras, concurrencia, correo, cookies, Origin o CSRF.
No permite retirar `AUTH_NOT_READY`: siguen pendientes la prueba de ejecución
en el entorno desplegado y los demás criterios de habilitación.

### 1. Autorizar y verificar el entorno

Antes de cualquier cambio alojado, revisar el esquema existente, permisos,
historial de migraciones y respaldo. No repetir las dos migraciones de creación
de perfiles que el usuario ya ejecutó manualmente.

La nueva `20261204020000_backend_sessions.sql` presupone `app_private` y Auth
reales. Crea un grupo NOLOGIN `backend_session_worker`, sin superusuario,
CREATEROLE, CREATEDB o BYPASSRLS; tabla privada con RLS/FORCE RLS y función de
consulta de existencia nativa. No crea una cuenta con contraseña.

No exponer `app_private` en la Data API. No aplicar archivos de `tests/support/`
en un proyecto real.

### 2. Cuenta de conexión separada

Después de autorizar y aplicar la nueva migración, un administrador puede crear
la cuenta técnica mediante una conexión PostgreSQL administrativa segura:

```sql
CREATE ROLE backend_sessions_login
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS;
GRANT backend_session_worker TO backend_sessions_login;
```

Configurar su contraseña mediante el prompt seguro `\password backend_sessions_login`
en `psql` (no pegar contraseñas en SQL Editor, Git o chat) y finalmente:

```sql
ALTER ROLE backend_sessions_login LOGIN;
```

La provisión anterior es un paso administrativo manual pendiente, no SQL que
ejecute el backend. La conexión de aplicación nunca usa `postgres`.
El repositorio verifica en cada transacción que `current_user` sea
`backend_sessions_login`, no tenga privilegios elevados y herede el grupo.

Para Vercel, usar el pooler Supabase en modo transacción y copiar host/puerto
exactos desde Connect. El usuario suele ser `backend_sessions_login.PROJECT_REF`;
el backend PostgreSQL sigue viendo `backend_sessions_login`.
Las consultas son parametrizadas sin prepared statements con nombre y solo
usan estado `SET LOCAL` dentro de la transacción. No dependen de conservar una
conexión entre solicitudes.

### 3. Variables exclusivas del backend

```dotenv
SESSION_DATABASE_URL=postgresql://backend_sessions_login.PROJECT_REF:PASSWORD_ENCODED@POOLER_HOST:6543/postgres
SESSION_ENCRYPTION_KEY=CLAVE_HEXADECIMAL_ALEATORIA_DE_64_CARACTERES
SESSION_DATABASE_CA=
```

Son placeholders, no valores para copiar sin sustituir. Generar la clave de
cifrado independientemente:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Configurar URL y clave juntas. Codificar caracteres especiales de la contraseña
en la URI. No añadir query params `sslmode`, `sslrootcert`, etc.: podrían
sobrescribir el objeto TLS del driver. TLS verifica certificados; si requiere
una CA del proyecto, configurar su PEM en `SESSION_DATABASE_CA` con saltos reales
o `\n`. Nunca usar `rejectUnauthorized:false`. Solo se permite TCP sin TLS para
loopback fuera de producción; la suite usa un socket Unix temporal.

No se copiaron credenciales técnicas al `.env` real ni se solicitó su envío por
chat. Una clave publicable Supabase no sustituye esta conexión PostgreSQL.

### 4. Retención y claves

Las filas revocadas se conservan sin tokens hasta su limpieza. Planificar una
tarea administrativa de borrado por lotes de filas con `expires_at` vencido,
fuera de las rutas HTTP. No se configura un cron remoto en esta fase.
Eliminar el registro/expirar la cookie no revoca por sí solo la sesión nativa;
logout explícito sí utiliza Supabase.

La clave de cifrado debe guardarse en un gestor de secretos y compartirse entre
instancias del entorno. No hay keyring de rotación aún: cambiarla sin recifrar
las filas las vuelve ilegibles y exige cerrar/recrear sesiones. Los JWT de
Supabase no cambian por rotar esta clave. No guardar tokens o URLs con contraseñas
en logs, métricas ni backups sin los controles correspondientes.

## API y Postman

Con un entorno autorizado ya preparado:

1. GET `/api/auth/csrf`, conservar cookie jar y `data.csrfToken`.
2. POST login con JSON y cabeceras Origin y X-CSRF-Token.
3. **Volver a GET csrf tras login**, porque ahora el token está ligado a la cookie
   opaca. Lo mismo tras confirmar recuperación o limpiar cookies.
4. GET `/api/auth/me` devuelve:

   ```json
   {
     "success": true,
     "data": {
       "user": {
         "id": "UUID",
         "email": "correo",
         "emailConfirmedAt": "fecha"
       }
     },
     "message": "Usuario autenticado"
   }
   ```

5. POST `/api/auth/refresh` con body `{}`, Origin y CSRF. Devuelve 200 sin tokens
   ni Set-Cookie. Puede reutilizar la sesión si aún está vigente.
6. POST `/api/auth/logout` con `{}`, Origin y CSRF. Devuelve 204 sin body y borra
   cookies solo si la operación terminó correctamente.

Errores: 401 `SESSION_INVALID`/`ACCESS_TOKEN_EXPIRED`, 409 `SESSION_BUSY` (reintentar),
422 para campos extra, 503 si falta configuración o hay indisponibilidad.
No enviar access token, refresh token, usuario o ID de sesión en el body.

## Pruebas

```bash
npm test
npm run test:db
npm run typecheck
npm run lint
npm run format:check
npm run build
```

Vitest usa el SDK oficial con JWT ES256 firmados por claves efímeras exclusivas
de prueba, JWKS/HTTP simulado, y pruebas de cookies/CSRF/errores. Esto no emite
credenciales reales ni contacta Supabase.

`test:db` crea PostgreSQL 16 desechable con Auth mínimo simulado. Aplica las
migraciones, prueba grants de la cuenta técnica y ejecuta dos pools independientes
del repositorio real para comprobar bloqueos, rollback, refresh/logout/reset
concurrentes y revocación. La base y cuenta de prueba se eliminan al finalizar.

Pendiente: integración con GoTrue/SMTP/Supavisor reales, generación oficial de
tipos Database, pruebas de fallos de red bajo carga y preparación operativa.

## Referencias oficiales

- [Supabase getClaims](https://supabase.com/docs/reference/javascript/auth-getclaims)
- [Sesiones y revocación](https://supabase.com/docs/guides/auth/sessions)
- [Pooler y conexión PostgreSQL](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Pool node-postgres](https://node-postgres.com/apis/pool)
- [TLS node-postgres](https://node-postgres.com/features/ssl)
