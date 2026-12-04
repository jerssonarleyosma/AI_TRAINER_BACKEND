# Configuración de Supabase — fase 2

## Qué está preparado

- SDK oficial `@supabase/supabase-js` 2.120.0, compatible con Node 24.
- Validación centralizada de URL y clave publicable al construir Express.
- Fábricas de clientes sin singleton, persistencia de sesión, renovación
  automática ni detección de sesiones en URLs.
- Contextos independientes para futuras consultas sometidas a RLS.
- Acceso a Storage a través del SDK, sin crear buckets ni implementar cargas.
- Pruebas con respuestas HTTP simuladas y valores ficticios.

Esta fase **no verifica conectividad real**, no crea recursos ni añade endpoints
de autenticación. Crear un cliente no verifica que la URL o clave sean reales.
`/api/health` sigue siendo liveness y no hace consultas a Supabase.

## Completar el entorno manualmente

1. Accede al Dashboard de un proyecto Supabase que tengas autorizado utilizar.
   Si todavía no existe, acuerda primero su creación, región y costes. Este
   repositorio no provisiona proyectos.
2. Obtén la URL del proyecto desde **Connect** y una **publishable key** desde
   **Settings → API Keys**. Las etiquetas del Dashboard pueden cambiar.
3. Copia `backend/.env.example` a `backend/.env` solo si este último no existe.
4. Completa los siguientes valores en ese archivo; no los pegues en el chat:

   ```dotenv
   SUPABASE_URL=https://tu-proyecto.supabase.co
   SUPABASE_PUBLISHABLE_KEY=sb_publishable_REEMPLAZAR_CON_TU_CLAVE
   ```

   Este ejemplo no contiene credenciales válidas. Usa el origen del proyecto,
   no `/rest/v1`, una URL de conexión PostgreSQL ni la URL del Dashboard.
   Los dominios personalizados HTTPS también son compatibles.

5. Ejecuta desde `backend/`:

   ```bash
   npm run dev
   ```

6. Comprueba en otra terminal:

   ```bash
   curl -i http://localhost:3000/api/health
   ```

Una respuesta 200 confirma que la configuración tiene formato válido y Express
responde, **no que la clave haya sido aceptada por Supabase**.
El arranque registra un evento seguro `startup_failed` si la configuración falla.
Las pruebas unitarias muestran qué variables se rechazan sin imprimir valores.

Para Supabase local se permite HTTP con `localhost`, `127.0.0.1` o `[::1]` fuera
de producción. No se instala ni inicia el stack local en esta fase. En
producción `APP_URL` y `SUPABASE_URL` deben usar HTTPS.

## Claves y contexto de usuario

La clave publicable identifica a la **aplicación**, no al usuario:

| Contexto            | Clave / token                      | Rol PostgreSQL habitual   |
| ------------------- | ---------------------------------- | ------------------------- |
| Sin usuario         | Clave publicable                   | `anon`                    |
| Usuario autenticado | Clave publicable + JWT del usuario | `authenticated`           |
| Administración      | Clave secreta elevada              | `service_role`, omite RLS |

Aunque este código se ejecuta en el backend, utiliza la clave publicable porque
debe respetar las políticas de cada usuario. No se necesita clave administrativa
ni contraseña PostgreSQL. El esquema rechaza `sb_secret_...` y claves JWT legacy
para evitar introducir privilegios por error.

La comprobación del prefijo es solo validación de configuración. La autenticidad
de una clave la determina Supabase, nunca su aspecto.

No añadas credenciales administrativas a variables públicas de Vite.

## Fábricas de clientes

`src/config/supabase.ts` no lee `process.env` ni crea clientes al importarse.
Recibe configuración ya validada y permite inyectar `fetch` para pruebas.

### `createPublicSupabaseClient(config)`

Crea una instancia nueva sin usuario. Sus operaciones de datos están sujetas
a permisos y RLS del rol `anon`. No debe usarse como sustituto del contexto de
un usuario para acceder a sus recursos.

Se configura `flowType: 'pkce'`, pero no se ha implementado todavía un flujo
Auth. El futuro adaptador de cookies deberá almacenar el verificador PKCE entre
solicitudes y gestionar sesiones mediante mecanismos oficiales.

### `createUserDataClient(config, verifiedAccessToken)`

Crea una instancia nueva para datos usando la opción oficial `accessToken`.
El SDK adjunta el JWT a las solicitudes y evita usar `client.auth` en esta
instancia, separando las operaciones de datos de las de sesión.

**Precondición:** el JWT debe proceder del futuro middleware de autenticación,
una vez validado mediante mecanismos oficiales. El nombre del parámetro no
garantiza que esté verificado; esta fábrica no autentica, no decodifica ni
valida criptográficamente tokens. No está conectada a ninguna ruta HTTP.
Supabase también comprobará el JWT cuando reciba la operación.

No se debe entregar aquí un token recibido sin validar del body, query string
o identificadores elegidos por el frontend. Tampoco acepta refresh tokens.

Ambas fábricas deshabilitan:

- `persistSession`: no almacenar sesiones en memoria o almacenamiento local.
- `autoRefreshToken`: no crear un renovador en segundo plano en serverless.
- `detectSessionInUrl`: el backend manejará explícitamente callbacks.

No reutilices clientes de usuarios entre solicitudes. Vercel puede mantener una
instancia viva y atender solicitudes concurrentes; un singleton mutable podría
mezclar sesiones. Los tests simulan dos contextos concurrentes para comprobar
que cada solicitud transporta su propio token.

## PostgreSQL, tipos y Storage

Las migraciones de `supabase/migrations/` se reconciliaron con el SQL original
compartido y con el endurecimiento que el usuario dice haber ejecutado.
Se probaron localmente, pero el resultado remoto no ha sido verificado.
No ejecutar nuevamente las migraciones de creación en el proyecto existente.
No hay repositorios ni consultas de negocio todavía.

Los tipos `Database` siguen pendientes de generación oficial: no están instalados
la CLI ni Docker y no se escribió un tipo a mano para simular esa generación.
Consulta `supabase/README.md` en la raíz para el procedimiento y las limitaciones.

Las pruebas de cabeceras y errores simulados **no verifican políticas RLS
reales**. La suite SQL de la fase 3 prueba las políticas en PostgreSQL local
con Auth mínimo simulado; queda pendiente verificar el stack Supabase completo.

Para Storage se reutilizará el cliente asociado al usuario. Antes de implementar
cargas habrá que definir:

- Buckets privados por defecto; públicos solo para contenido deliberadamente
  accesible sin autenticación.
- Políticas sobre `storage.objects`, propiedad y prefijos por usuario.
- Límites de tamaño y tipos permitidos, sin confiar solo en el MIME declarado.
- URLs firmadas de duración limitada: quien posea la URL podrá usarla hasta
  su vencimiento, por lo que no deben registrarse.

No hay políticas de Storage, buckets, URLs firmadas ni cargas implementadas.

## Configuración Auth diferida

La fase 4 ya implementa los flujos por correo en el backend. Consulta
[auth-email.md](auth-email.md) para instrucciones completas y pasos Postman.
El agente no ha modificado la configuración de Auth del proyecto remoto; sigue pendiente:

- Confirmación obligatoria de correo y configuración de envío/SMTP.
- Site URL, callbacks exactos y lista permitida de redirecciones.
- Plantillas de confirmación y recuperación compatibles con el backend.
- Google Cloud Console y proveedor Google en Supabase, con PKCE.

No desactives la confirmación de correo para facilitar pruebas. No actives
flujos públicos antes de incorporar controles de origen/CSRF, cookies y límites.
No se han aplicado estas opciones automáticamente. Deben revisarse en un
entorno autorizado antes de probar los flujos con cuentas reales.

## Pruebas y límites

El SDK instalado presenta un conflicto entre sus declaraciones WebAuthn y los
tipos DOM de TypeScript 6. Se activa `skipLibCheck` para omitir la comprobación
interna de archivos `.d.ts` de dependencias; el código propio sigue verificado
con `strict` y `exactOptionalPropertyTypes`. Esto no corrige el defecto upstream;
habrá que reevaluarlo al actualizar el SDK. `noEmitOnError` impide generar un
build cuando nuestro código tiene errores de tipos.

```bash
npm test
npm run typecheck
npm run lint
npm run format:check
npm run build
```

Vitest suministra exclusivamente configuración ficticia desde
`tests/fixtures/env.ts`; no requiere `.env`, acceso al Dashboard ni credenciales
reales. Las pruebas del SDK inyectan `fetch` simulado.

El agente no ha ejecutado migraciones remotas, conexiones de prueba a un proyecto,
cambios remotos, comandos `supabase link/db push` ni despliegues. Las migraciones
reconciliadas solo se ejecutaron aquí en PostgreSQL temporal; el usuario indica
haber ejecutado el SQL manualmente en Supabase, sin verificación independiente.
La siguiente fase
requiere aprobación independiente.

La fase 5 ya implementa sesiones cifradas en PostgreSQL y cookie opaca. La
conexión técnica real y la nueva migración todavía no están configuradas.
Consultar [sessions.md](sessions.md) antes de usar login o recuperación reales.

## Documentación oficial consultada

- [Inicialización del SDK](https://supabase.com/docs/reference/javascript/initializing)
- [Claves API y privilegios](https://supabase.com/docs/guides/api/api-keys)
- [Clientes por solicitud y estado en Vercel](https://supabase.com/docs/guides/auth/server-side/advanced-guide)
