# AI Trainer — Backend

Backend independiente del frontend, desarrollado con Node.js 24, Express 5,
TypeScript estricto y ESM. Gestor de paquetes: NPM 11.

## Estado: fase 5 (validada localmente; conexión técnica remota pendiente)

Implementados: configuración inicial, validación del entorno, endpoint de salud,
cabeceras de seguridad, errores JSON, logs estructurados, pruebas y configuración
del SDK oficial de Supabase con clientes aislados por contexto. Migración inicial
de perfiles, roles y RLS preparada y probada en PostgreSQL temporal local.
Implementados también registro, login, confirmación y recuperación de contraseña
mediante Supabase Auth, con cookies HttpOnly y protección CSRF inicial.
Sesiones BFF con referencias opacas, tokens cifrados y coordinación PostgreSQL
para `/me`, `/refresh`, `/logout` y recuperación.

**Pendientes:** configuración/verificación remota de las sesiones, OAuth,
middlewares de roles, cargas de Storage, rate limiting distribuido y despliegue.
Las rutas de autenticación están bloqueadas en producción: no es una API lista
para ofrecer acceso público.

Consulta [backend/docs/auth-email.md](backend/docs/auth-email.md) para los
endpoints, configuración manual de Supabase, cookies, pruebas y pasos Postman.
Consulta [backend/docs/sessions.md](backend/docs/sessions.md) para fase 5,
concurrencia y cuenta técnica. Sin esa configuración, login falla cerrado con 503;
health sigue disponible y las pruebas locales no requieren credenciales reales.

**El usuario indica haber creado y ajustado las tablas en Supabase; el agente
no ha verificado el resultado remoto.** Se reconciliaron las migraciones y
pruebas locales con `profiles`, `roles` y `user_roles`. No volver a ejecutar
los scripts de creación sobre ese proyecto. Consulta
[supabase/README.md](supabase/README.md) para conocer el modelo, permisos, pruebas
y limitaciones. El agente no ha creado usuarios ni datos reales.

## Inicio local

Desde la raíz del repositorio:

```bash
nvm use
cd backend
npm ci
cp -n .env.example .env
# Completa SUPABASE_URL y SUPABASE_PUBLISHABLE_KEY en .env antes de iniciar.
# Configura también AUTH_COOKIE_SECRET como indica .env.example.
npm run dev
```

`nvm` es opcional si ya tienes Node 24. Node carga `.env` nativamente; no se
requiere `dotenv`. Desde la fase 2 las variables de Supabase son obligatorias,
aunque `/api/health` sigue sin contactar al proveedor. No guardes secretos en Git
ni sobrescribas un `.env` existente: en ese caso edítalo manualmente.

```bash
curl -i http://localhost:3000/api/health
```

Respuesta HTTP 200:

```json
{
  "success": true,
  "data": { "status": "ok" },
  "message": "Backend operativo"
}
```

Es una comprobación de **liveness**: demuestra que Express responde, no que la
base de datos esté disponible. No accede a servicios externos. La respuesta no
se almacena en caché y no expone versiones, credenciales ni detalles internos.

En Postman: crea una solicitud GET a `http://localhost:3000/api/health`,
sin autenticación, y verifica el código 200 y el JSON anterior.

## Comandos

Ejecutar desde `backend/`:

| Comando | Función |
| --- | --- |
| `npm run dev` | Desarrollo con recarga automática |
| `npm run typecheck` | Comprobar tipos de código, pruebas y configuración Vitest |
| `npm run lint` | Analizar código; advertencias hacen fallar la verificación |
| `npm run format` | Aplicar Prettier |
| `npm run format:check` | Verificar formato sin modificar archivos |
| `npm test` | Ejecutar pruebas una vez |
| `npm run test:watch` | Pruebas en modo observación |
| `npm run test:db` | Probar migraciones y RLS en PostgreSQL temporal local |
| `npm run build` | Compilar únicamente `src/` a `dist/` |
| `npm start` | Iniciar el JavaScript compilado localmente |

Versiona `backend/package-lock.json` y utiliza `npm ci` para instalaciones
reproducibles. TypeScript 6.0 se seleccionó porque la versión elegida de
typescript-eslint todavía no declara compatibilidad con TypeScript 7.

## Configuración

| Variable | Valor local predeterminado | Validación |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test` o `production` |
| `PORT` | `3000` | Entero entre 1 y 65535 |
| `APP_URL` | `http://localhost:3000` | Origen HTTP(S), sin credenciales, ruta, query ni fragmento |
| `SUPABASE_URL` | Obligatoria | Origen HTTPS; HTTP solo en loopback fuera de producción |
| `SUPABASE_PUBLISHABLE_KEY` | Obligatoria | Formato moderno `sb_publishable_...`; se rechazan claves administrativas y legacy |
| `AUTH_COOKIE_SECRET` | Obligatoria | 32 bytes aleatorios en 64 caracteres hexadecimales; solo backend |
| `SESSION_DATABASE_URL` | Opcional hasta configurar sesiones | URI de cuenta técnica restringida, sin query params |
| `SESSION_ENCRYPTION_KEY` | Obligatoria con la URI anterior | 32 bytes aleatorios hexadecimales, distintos de la clave CSRF |
| `SESSION_DATABASE_CA` | Opcional | CA pública PEM para verificar TLS de PostgreSQL |

En producción `APP_URL` debe definirse explícitamente con HTTPS. La validación
ocurre al construir la aplicación, tanto en local como en la entrada serverless.
Las variables de Supabase ya son obligatorias; validar su formato no demuestra
que existan ni que correspondan al mismo proyecto.

Consulta [la guía de configuración de Supabase](backend/docs/supabase.md) para
obtener los valores, entender los clientes y conocer los límites de esta fase.

## Arquitectura y archivos

```text
backend/
  src/
    config/env.ts                 Validación y lectura centralizada del entorno
    config/supabase.ts            Fábricas de clientes Supabase sin sesión compartida
    config/session-database.ts    Pool técnico limitado para sesiones
    controllers/auth.controller.ts Flujos HTTP de autenticación por correo
    services/auth.service.ts      Casos de uso y errores públicos
    repositories/auth.repository.ts Adaptador del proveedor Supabase Auth
    repositories/session.repository.ts Persistencia privada y bloqueos de fila
    services/session.service.ts   Ciclo de vida de sesiones coordinadas
    middlewares/authenticate.ts   Validación de acceso a recursos
    utils/session-crypto.ts       Cifrado autenticado y referencias opacas
    schemas/env.schema.ts         Contrato Zod del entorno
    controllers/health.controller.ts Respuesta HTTP de salud
    routes/health.routes.ts       Ruta de salud
    routes/index.ts               Rutas generales de la API
    routes/auth.routes.ts         Rutas Auth, validación, CSRF y bloqueo de producción
    middlewares/not-found.ts      Recursos inexistentes
    middlewares/error-handler.ts  Normalización segura de errores
    errors/app-error.ts           Error conocido con código y estado HTTP
    types/api-response.ts         Contratos de respuestas
    utils/logger.ts               Logs JSON con campos permitidos
    app.ts                        Composición de Express y dependencias, sin listen
    server.ts                     Puerto local y cierre ante señales
  tests/fixtures/                 Configuración ficticia para pruebas
  tests/unit/                     Entorno y clientes Supabase con HTTP simulado
  tests/integration/              HTTP con Supertest
```

`tsconfig.json` verifica todo el TypeScript; `tsconfig.build.json` compila solo la
aplicación. `eslint.config.js` usa flat config y reglas con información de tipos.
Prettier se ejecuta por separado para no mezclar formato y análisis.

Flujo futuro: rutas → controladores → servicios → repositorios → Supabase.
Los servicios contendrán casos de uso y los repositorios acceso a datos con RLS.
Salud sigue sin necesitar servicios ni repositorios artificiales. El repositorio
Auth encapsula un proveedor externo, no consultas SQL.
Tampoco se crean carpetas vacías para frontend, migraciones o funciones futuras.

## Seguridad base y límites

- Helmet, cabecera `X-Powered-By` deshabilitada.
- Cuerpo JSON limitado a 16 KiB, sin descompresión de cuerpos entrantes.
- Errores uniformes: 400 JSON inválido, 404 ruta inexistente, 413 cuerpo
  demasiado grande, 415 codificación no admitida y 500 inesperado.
- Sin stack traces ni errores crudos en respuestas o logs.
- Logs JSON de eventos de arranque y errores internos, sin cuerpos, cookies,
  cabeceras, query strings ni credenciales.
- Auth exige Origin permitido, JSON y token CSRF en sus POST.
- No se habilita CORS ni se confía automáticamente en proxies.
- Auth está bloqueado en producción hasta completar las protecciones pendientes.
- Sin almacenamiento local persistente ni sesiones en memoria.

El formato de error es:

```json
{
  "success": false,
  "error": { "code": "NOT_FOUND", "message": "Recurso no encontrado" }
}
```

Las pruebas actuales no usan credenciales reales ni contactan Supabase. Usan su
SDK con HTTP simulado para comprobar configuración y aislamiento de clientes.
Las pruebas SQL separadas comprueban grants y RLS en PostgreSQL con Auth simulado.
Los tests Auth comprueban llamadas del SDK con HTTP simulado y flujos de cookies,
validación y CSRF mediante Supertest. No comprueban aún validez criptográfica
de JWT emitidos por el proyecto remoto ni el stack Supabase completo.
La fase 5 sí verifica firmas ES256 con claves efímeras mediante el SDK oficial.
`test:db` usa dos pools independientes contra PostgreSQL temporal para probar
concurrencia y permisos reales. OpenAPI y Swagger se incorporarán
en la fase 9, con documentación deshabilitada o restringida en producción.

## Vercel: preparación, no despliegue

La integración oficial reconoce `src/app.ts` con exportación predeterminada.
El directorio raíz del proyecto backend en Vercel será `backend/` y el runtime
Node 24. No se necesita un adaptador `api/` ni configuración heredada de
`builds/routes`. `server.ts` existe únicamente para ejecución local.

No se ha instalado Vercel CLI ni desplegado nada. La compatibilidad del punto
de entrada sigue la documentación oficial; su ejecución en Vercel se verificará
en la fase 10 con autorización.

El frontend vive en otro repositorio. La futura integración consumirá `/api`
mediante HTTP. Se priorizará un mismo origen público usando enrutamiento en
Vercel; si se eligen orígenes diferentes, habrá que configurar CORS restrictivo,
credenciales y cookies apropiadas antes de integrar la autenticación.

## Próximas fases (requieren aprobación)

6. Google OAuth con PKCE y redirecciones permitidas.
7. Roles, permisos y políticas RLS adicionales.
8. Endurecimiento y rate limiting distribuido.
9. OpenAPI, Swagger, Postman y ampliación de pruebas.
10. Preparación y validación de Vercel.

La seguridad y las pruebas se incorporarán progresivamente; no se posponen
protecciones necesarias de autenticación hasta la fase 8. No se ejecutarán
migraciones remotas ni despliegues sin autorización explícita.

## Referencias oficiales

- [Express](https://expressjs.com/en/starter/installing.html)
- [Express en Vercel](https://vercel.com/docs/frameworks/backend/express)
- [Módulos TypeScript](https://www.typescriptlang.org/docs/handbook/modules/reference.html)
- [ESLint flat config](https://eslint.org/docs/latest/use/configure/configuration-files)
- [Zod](https://zod.dev/)
- [Vitest](https://vitest.dev/guide/)
- [Supabase: inicialización](https://supabase.com/docs/reference/javascript/initializing)
- [Supabase: claves API](https://supabase.com/docs/guides/api/api-keys)
