# Autenticación por correo — fase 4, actualizada para sesiones de fase 5

## Alcance y estado

Implementación exclusivamente backend, sin interfaces gráficas. Se usa Supabase
Auth para contraseñas, verificación de correo, emisión de JWT y revocación.
El backend no guarda contraseñas, no firma JWT propios ni devuelve credenciales
de sesión al JavaScript del frontend.

**El agente no ha creado usuarios, enviado correos ni modificado el proyecto remoto.**
El usuario indica haber creado y endurecido el esquema manualmente; su estado
alojado sigue sin verificarse. El historial local ya refleja ese SQL.
Las pruebas utilizan datos ficticios, HTTP simulado y `fetch` externo bloqueado.

Las rutas `/api/auth/*` están **bloqueadas en `NODE_ENV=production`** con 503
`AUTH_NOT_READY`. No cambiar `NODE_ENV` para eludir ese bloqueo en un despliegue:
faltan rate limiting distribuido de la API y
verificación con el stack real. `/api/health` permanece disponible.

La fase 5 ya incorpora `me`, cierre de sesión y renovación coordinada mediante
PostgreSQL. Consulta [sessions.md](sessions.md) para el modelo de cookie opaca,
la cuenta técnica y la configuración pendiente. Google y los permisos
administrativos siguen fuera de este alcance.

## Archivos y responsabilidades

| Archivo en `src/`                 | Función                                                         |
| --------------------------------- | --------------------------------------------------------------- |
| `routes/auth.routes.ts`           | Rutas, bloqueo de producción y composición de middlewares       |
| `controllers/auth.controller.ts`  | Entrada HTTP validada, cookies y respuestas sin tokens          |
| `services/auth.service.ts`        | Casos de uso, URLs controladas y errores públicos               |
| `repositories/auth.repository.ts` | Operaciones oficiales de Supabase Auth, sin SQL ni HTTP Express |
| `types/auth.ts`                   | Contratos del proveedor y sesión interna                        |
| `schemas/auth.schema.ts`          | Zod estricto para body, query y contexto interno                |
| `middlewares/validate.ts`         | Validación, exige JSON y guarda resultados en `res.locals`      |
| `middlewares/csrf.ts`             | Origin y token CSRF firmado de doble envío                      |
| `utils/auth-cookies.ts`           | Cookies de sesión, CSRF y recuperación                          |
| `utils/signed-value.ts`           | HMAC estándar para contextos y expiración; no crea JWT          |
| `errors/auth-provider-error.ts`   | Fallos internos normalizados del proveedor                      |

`app.ts` conecta estas capas. Se puede inyectar un proveedor de prueba sin
alterar los controladores. Cada operación real crea su propio cliente Supabase;
no se comparte una sesión entre solicitudes.

## Requisitos antes de usar cuentas reales

La aprobación de implementación **no autoriza aplicar migraciones ni configurar
el proyecto remoto**. Primero habrá que autorizar y comprobar por separado:

1. Verificar que las tablas, triggers, RLS y permisos del entorno coinciden con
   el esquema reconciliado. No volver a crear tablas en el proyecto que el
   usuario ya preparó. Sin trigger, Auth podría crear identidades sin perfil.
2. En Supabase, habilitar Email/password y mantener **Confirm email** activado.
   La aplicación rechaza un alta que devuelva sesión automática y un login
   cuyo usuario no tenga `email_confirmed_at`.
3. Configurar Site URL y Redirect URLs del entorno.
4. Adaptar las plantillas de confirmación y recuperación como se explica abajo.
5. Configurar SMTP apropiado o usar el stack local con Mailpit. El envío
   integrado alojado tiene fuertes restricciones (incluido un límite típico
   de 2 correos/hora); no se debe usar como servicio de correo de producción.
6. Revisar límites y protecciones de Supabase Auth antes de pruebas manuales.

No necesitas claves administrativas de Supabase ni secreto JWT. La fase 5 sí
necesita una cuenta PostgreSQL técnica restringida para almacenar sesiones,
no la contraseña de una cuenta administrativa. Ver [sessions.md](sessions.md).

El guard de producción protege nuestra API, **no deshabilita el servicio Auth
de Supabase**. La clave publicable permite llamar directamente a ese servicio.
Sus límites, confirmación, política de contraseñas y habilitación de registros
deben configurarse también en Supabase; no dependen de los controles Express.
Mantén los registros del proyecto cerrados si todavía no está autorizado su uso.

## Configuración local y clave del backend

Se añade `AUTH_COOKIE_SECRET` a la validación de entorno. Son 32 bytes aleatorios
codificados en 64 caracteres hexadecimales minúsculos:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Guarda el resultado en `backend/.env`, no en Git ni en el frontend:

```dotenv
AUTH_COOKIE_SECRET=REEMPLAZAR_POR_EL_RESULTADO
```

Se generó una clave local en el `.env` existente sin cambiar la URL y clave
publicable de Supabase. Para cada entorno real se debe generar su propia clave
y compartirla solo entre las instancias de ese entorno. Rotarla invalida los
contextos CSRF e inicio de recuperación, no los JWT que haya emitido Supabase.

No es una clave administrativa de Supabase: sirve únicamente para HMAC de
contextos CSRF e inicio de recuperación. No cifra contenido; los tokens ahora
se cifran por separado en PostgreSQL con `SESSION_ENCRYPTION_KEY`. El propósito
persistido en esa tabla separa login y recuperación.

`npm run dev` escucha solo en `127.0.0.1`. Usa `localhost` de forma consistente
en las URLs del navegador y `APP_URL=http://localhost:3000`. No mezcles cookies
de `localhost` con `127.0.0.1`.

## API disponible

Todas las respuestas JSON usan los contratos de la API. Los POST exigen:

```http
Origin: http://localhost:3000
Content-Type: application/json
X-CSRF-Token: <valor obtenido en /api/auth/csrf>
Cookie: <cookies del mismo cliente>
```

No se aceptan identificadores, roles, metadata ni URLs de retorno en los bodies.
No se habilita CORS. Para desarrollar el frontend después, se recomienda proxy
del mismo origen; si usa otro origen habrá que aprobar la configuración.

| Método y ruta                    | Entrada                                  | Respuesta principal                                |
| -------------------------------- | ---------------------------------------- | -------------------------------------------------- |
| GET `/api/auth/csrf`             | Sin body                                 | 200, `{ csrfToken }` en `data` y cookie HttpOnly   |
| POST `/api/auth/register`        | `{ "email", "password" }`                | 201, mensaje genérico, sin sesión                  |
| POST `/api/auth/login`           | `{ "email", "password" }`                | 200, cookie opaca HttpOnly; `data: null`           |
| GET `/api/auth/confirm`          | `type=signup&token_hash=...`             | 200, confirma correo sin login                     |
| POST `/api/auth/forgot-password` | `{ "email" }`                            | 200 genérico y contexto de recuperación            |
| GET `/api/auth/confirm`          | `type=recovery&state=...&token_hash=...` | 200 y referencia opaca de recuperación             |
| POST `/api/auth/reset-password`  | `{ "password" }`                         | 200, limpia cookies; exige recuperación verificada |

El token CSRF sí es accesible al frontend: no es un JWT, contraseña ni token
de sesión de Supabase. El frontend lo envía como cabecera, nunca obtiene
access/refresh tokens. Las respuestas de autenticación no se cachean.

### Validaciones

- Email válido, máximo 254 caracteres; se normaliza a minúsculas.
- Nuevas contraseñas: mínimo 12 caracteres y máximo 72 bytes UTF-8. No se
  recortan espacios ni se modifican contraseñas antes de enviarlas a Supabase.
- Login no aplica retroactivamente esa política a cuentas existentes.
- Campos extra, queries duplicadas/objetos inesperados o tipos de enlace
  distintos de `signup` y `recovery`: 422.
- Body no JSON: 415; JSON malformado: 400; body excesivo: 413.

### Respuestas y errores

Ejemplo de login correcto:

```json
{
  "success": true,
  "data": null,
  "message": "Sesión iniciada"
}
```

Ejemplo de credenciales incorrectas o cuenta no confirmada:

```json
{
  "success": false,
  "error": {
    "code": "INVALID_CREDENTIALS",
    "message": "Correo o contraseña incorrectos"
  }
}
```

Otros errores: 403 `ORIGIN_FORBIDDEN`, `CSRF_INVALID` o
`RECOVERY_CONTEXT_INVALID`; 401 `INVALID_RECOVERY_SESSION`;
400 `INVALID_AUTH_LINK`; 422 `VALIDATION_ERROR` o `PASSWORD_POLICY`;
429 `RATE_LIMITED`; 503 cuando el proveedor no está disponible o la ruta no
está habilitada para producción. Errores internos no se devuelven al cliente.

Registro duplicado y alta nueva comparten código/mensaje. Recuperación no
revela si existe la cuenta; también se ocultan los límites específicos de
envío por email para no convertirlos en un oráculo de existencia. Los límites
globales/IP del proveedor sí se traducen a 429.
Esto no garantiza tiempos idénticos ni sustituye los controles antiabuso futuros.

## Plantillas de email y enlaces

Estas instrucciones son configuración manual pendiente, no cambios ya realizados.

El backend construye las URLs únicamente desde `APP_URL`, sin confiar en
`Host`, `next` ni redirecciones aportadas por el cliente.

En la plantilla de **Confirm sign up**, utilizar un enlace cuyo destino sea:

```html
<a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}"> Confirmar correo </a>
```

`emailRedirectTo` siempre será:

```text
http://localhost:3000/api/auth/confirm?type=signup
```

En **Reset password**, utilizar también:

```html
<a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}">
  Restablecer contraseña
</a>
```

El backend proporciona `redirectTo` con `type=recovery` y un `state` firmado
propio de esa solicitud. Se debe conservar completo; no sustituirlo por una
URL fija que pierda el estado.

Configura en Supabase el callback del entorno en la lista permitida de
redirecciones. Comprueba cómo la versión del Dashboard compara query strings
y patrones: autoriza únicamente el callback previsto en tu origen, nunca un
comodín de dominio o una URL elegida por el usuario. Para la URL dinámica de
recuperación puede requerirse un patrón restringido al callback de ese entorno.
Verifica el email realmente renderizado antes de habilitar el flujo.

La plantilla no debe usar el flujo implícito que entrega credenciales en el
fragmento de URL: el servidor no recibe ese fragmento. Aquí se intercambia
`token_hash` mediante `verifyOtp` oficial. Google PKCE queda para la fase 6.

La confirmación de registro devuelve JSON, no HTML ni redirección al frontend.
No se conserva su sesión: el usuario debe hacer login después.

**Escáneres de correo:** un GET de confirmación de registro puede consumir el
enlace de un solo uso. La recuperación no consume el token sin su cookie de
inicio, pero la confirmación de registro mantiene ese límite conocido. Antes
de producción se evaluará confirmación explícita POST/OTP con el frontend.
No se implementa una pantalla en esta fase.

No registres token hashes, URL completa de confirmación, cookies ni bodies.
El logger de la aplicación no lo hace; habrá que revisar también los logs del
proxy/plataforma antes de producción.

## Cookies, recuperación y sesiones

Todas usan HttpOnly, `Path=/`, SameSite=Lax y sin Domain; Secure en producción.
En producción llevan prefijo `__Host-`. Las rutas siguen bloqueadas allí.

| Cookie local        | Contenido / duración                                   |
| ------------------- | ------------------------------------------------------ |
| `at-csrf`           | Nonce firmado; 1 hora                                  |
| `at-session`        | Referencia opaca; máximo absoluto de 30 días           |
| `at-recovery-state` | Contexto firmado de inicio de recuperación; 20 minutos |
| `at-recovery`       | Referencia opaca de recuperación, hasta 10 minutos     |

La expiración del navegador no revoca por sí sola una sesión Supabase.
Existen `/refresh`, `/me` y `/logout`; el cliente debe solicitar la renovación
mediante POST, no hay auto-refresh en segundo plano. Ver [sessions.md](sessions.md).

El enlace de recuperación debe abrirse **en el mismo navegador que lo solicitó**.
El backend comprueba cookie/estado antes de consumir el token. Luego emite una
cookie opaca cuyo propósito queda registrado en PostgreSQL: un token de login normal,
aunque fuera válido, no autoriza `/reset-password`.

Antes de cambiar la contraseña se verifica identidad con `auth.getUser`, se
comprueba la vigencia del refresh con `refreshSession`, se compara la identidad
y se llama a `updateUser`. Finalmente se solicita `signOut({scope:'global'})`
y se limpian las cookies de recuperación/login. No se da por válido un JWT
por decodificarlo.

Un fallo tras cambiar la contraseña y antes de revocar puede producir respuesta
de error aunque la contraseña haya cambiado. Son llamadas externas, no una
transacción PostgreSQL atómica; se debe iniciar un nuevo flujo para reintentar.
Al intentar reset bajo bloqueo se consume el contexto backend incluso si falla
el proveedor. Ante un conflicto 409 no se consume ni se borran cookies; reintentar.

Los JWT ya emitidos no quedan invalidados universalmente por signOut. El backend
ahora comprueba la sesión nativa y coordina refresh/logout/reset con bloqueos
de fila. Esto no convierte Auth y PostgreSQL en una transacción distribuida:
ver límites y escenarios de fallo en [sessions.md](sessions.md).

Las referencias opacas son pequeñas; los JWT grandes permanecen cifrados en la
base de datos, sin necesitar chunking de cookies.

## Rate limiting: límite pendiente y bloqueo de producción

No se ha añadido un limitador en memoria: no serviría entre instancias.
Supabase Auth aplica sus propios límites, pero no son un rate limiter completo
de `/api/auth/*`. Con backend intermediario puede observar la IP del servidor,
no la del navegador. No se confía en `X-Forwarded-For` aportado por el cliente
ni se usa una clave administrativa para reenviarla.

Hace falta elegir y configurar un limitador distribuido y protección de fuerza
bruta antes de abrir estas rutas al público. Hasta entonces solo son para
desarrollo controlado en loopback y pruebas simuladas. No habilitar producción
quitando el guard sin completar esa revisión.

## Postman: flujo de prueba manual

Solo después de autorizar/preparar un entorno de Auth real o un stack local
oficial. Estos pasos sí crearán cuentas o enviarán correos en ese entorno.

1. Define `baseUrl=http://localhost:3000`. Mantén activado el cookie jar.
2. GET `{{baseUrl}}/api/auth/csrf`. Guarda `data.csrfToken` como variable `csrf`.
   En la pestaña Scripts / Post-response puedes usar:

   ```js
   pm.environment.set('csrf', pm.response.json().data.csrfToken);
   ```

3. Para todos los POST usa `Origin: http://localhost:3000`,
   `X-CSRF-Token: {{csrf}}` y body raw JSON.
4. POST `/api/auth/register`:

   ```json
   { "email": "TU_CORREO_DE_PRUEBA", "password": "TU_CONTRASEÑA_DE_PRUEBA" }
   ```

5. Abre el enlace de confirmación del correo o ejecútalo como GET en Postman.
6. POST `/api/auth/login` con esas credenciales. Verifica la cookie opaca
   HttpOnly y que el body/cookies no contienen JWT ni refresh tokens.
   Vuelve a GET `/api/auth/csrf`, porque el token se vincula al nuevo contexto.
7. POST `/api/auth/forgot-password` con `{ "email": "TU_CORREO_DE_PRUEBA" }`.
8. Ejecuta el enlace de recuperación **desde Postman con el mismo cookie jar**,
   no desde otro navegador. El enlace en un navegador distinto será rechazado.
   Vuelve a GET `/api/auth/csrf` tras confirmar la recuperación.
9. POST `/api/auth/reset-password` con `{ "password": "TU_NUEVA_CONTRASEÑA" }`.
   Verifica que se borran cookies y que puedes iniciar sesión con la nueva clave.
10. Tras el reset, vuelve a GET `/csrf` antes de otro POST, porque se limpió.

Pruebas negativas: omitir CSRF/Origin → 403; añadir `role` al registro → 422;
credenciales incorrectas → 401; reset sin contexto → 401; token de confirmación
expirado/reutilizado → 400.

## Verificaciones automatizadas

Desde `backend/`:

```bash
npm test
npm run typecheck
npm run lint
npm run format:check
npm run build
npm run test:db
```

La suite utiliza el SDK real con HTTP simulado para revisar las llamadas a
Supabase, y Supertest con un proveedor inyectado para verificar los flujos HTTP.
No constituye una prueba end-to-end con correos, JWT firmados por Supabase ni
sesiones alojadas. Los tipos Database oficiales siguen pendientes.

## Referencias oficiales consultadas

- [Password Auth y confirmación por token hash](https://supabase.com/docs/guides/auth/passwords)
- [Plantillas de email](https://supabase.com/docs/guides/auth/auth-email-templates)
- [Rate limits e IP forwarding](https://supabase.com/docs/guides/auth/rate-limits)
- [Sesiones y revocación](https://supabase.com/docs/guides/auth/sessions)
