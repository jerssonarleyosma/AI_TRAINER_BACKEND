# Habilitación limitada: correo y contraseña

Objetivo: iniciar sesión con cuentas existentes y confirmadas a través del
proxy HTTPS del frontend. No requiere SMTP propio para este alcance. No habilita
registro, confirmación, recuperación, Google ni autorización administrativa.

## Estado y límites de autorización

El valor por defecto sigue siendo `AUTH_PRODUCTION_MODE=disabled`. El cambio de
código no abre Auth. No se aplican migraciones remotas ni se cambian variables
de Vercel automáticamente. Los secretos, el certificado descargado y los
archivos de verificación locales no se deben adjuntar a un commit por accidente.

Modos exclusivos de producción:

- `disabled`: todas las rutas Auth responden 503 `AUTH_NOT_READY`.
  No conecta para inspeccionar.
- `verify`: comprueba DB desde el runtime, permite GET csrf y valida
  Origin/CSRF en POST login. El login termina en 503 sin llamar a Supabase.
  Me, refresh, logout, registro y recuperación permanecen bloqueados.
- `login_only`: tras comprobar DB permite csrf, login, me, refresh y logout.
  Registro, confirmación y recuperación siguen bloqueados.

Los modos no alteran HTTPS, cookies HttpOnly/Secure/__Host-, confirmación de
correo, Origin exacto ni CSRF. No cambiar `NODE_ENV=production`.

## Secuencia de despliegue

1. Revisar y autorizar por separado **solo**
   `supabase/migrations/20261204030000_login_rate_limits.sql`. Comprobar antes
   si la tabla ya existe; no repetir migraciones previas de perfiles o sesiones.
   La nueva migración agrega únicamente tabla/índice/política/permisos del límite
   de login; no modifica usuarios ni contraseñas. No exponer `app_private` en la API.
2. Subir los cambios de código revisados y desplegar en Vercel con Auth deshabilitada.
3. Confirmar las variables Production del backend: `APP_URL` debe ser exactamente
   `https://ai-trainer-frontend-three.vercel.app`, `NODE_ENV=production`, conexión
   técnica, claves distintas y CA PEM completa en `SESSION_DATABASE_CA`.
4. Con autorización para la verificación de lectura, configurar en Production
   `AUTH_PRODUCTION_MODE=verify` y hacer redeploy.
5. Desde `backend/`, ejecutar sin contraseñas ni tokens reales:

   ```bash
   npm run verify:auth-proxy -- https://ai-trainer-frontend-three.vercel.app
   ```

   Verifica por el proxy: cookie CSRF reenviada con atributos seguros, Origin
   ajeno/ausente rechazado, CSRF ausente/alterado rechazado y login aún bloqueado.
   Usa un email ficticio reservado `.invalid`. No crea usuarios ni intenta iniciar
   una sesión real en modo verify. No imprime cookies ni cuerpos de respuesta.
   Requiere acceso público al frontend o gestionar aparte la protección del
   despliegue; no deshabilitar controles de la API para eludirla.

6. En **Runtime Logs de Vercel**, exigir `auth_readiness_passed`. Ese evento
   proviene de la comprobación TLS, cuenta técnica, permisos y tablas desde el
   propio runtime, no del resultado de health. Si aparece
   `auth_readiness_failed`, mantener verify/disabled y revisar configuración.
   Ese evento incluye `check` (etapa) y `code` (código permitido); nunca
   credenciales, mensajes crudos, host o detalles SQL. `CHECK_FAILED` indica
   una comprobación de seguridad falsa; `UNCLASSIFIED` no adivina la causa.
7. Verificar localmente las pruebas de límites PostgreSQL entre dos pools y
   el rechazo de cuentas sin confirmar en el adaptador oficial. Confirmar
   que la cuenta real que se usará tiene correo confirmado y que el frontend
   maneja 401 como ausencia de sesión y 429/Retry-After sin reintentos agresivos.
8. **Solicitar aprobación de habilitación** tras esos resultados. Solo entonces
   configurar `AUTH_PRODUCTION_MODE=login_only`, redeploy y probar desde el
   navegador con la cuenta confirmada. Comprobar login, nuevo CSRF, me, refresh,
   logout y que la cookie revocada ya no autentica. Verificar aceptación real
   de cookies bajo el dominio del frontend; la prueba Node no simula todas
   las políticas del navegador. Las credenciales se introducen solo en la UI.
9. Si falla la prueba real, volver a `disabled` y redeploy. Cerrar la API
   **no revoca por sí solo las sesiones ya emitidas**. Si hay sospecha de
   compromiso, ejecutar además un procedimiento de revocación autorizado.

## Límite compartido de intentos

- 60 POST de login válidos por minuto en todo el entorno y 5 por cuenta cada
  15 minutos, incluyendo intentos exitosos. Se evalúa tras Origin, CSRF y Zod.
- PostgreSQL serializa atómicamente los buckets entre instancias. Rechazos
  persistidos, respuesta 429 `LOGIN_RATE_LIMITED` y `Retry-After` en segundos.
- Claves HMAC con separación de propósito: no almacena email ni IP en claro,
  contraseña, cookies o tokens. No confía en IPs de cabeceras del proxy.
- Sin DB o con permisos incorrectos falla cerrado con 503; no hay fallback en memoria.
- Límite global deliberadamente conservador para el alcance inicial: un atacante
  puede agotar el presupuesto global o bloquear temporalmente una cuenta conocida.
  No sustituye WAF/anti-DDoS ni las protecciones de Supabase Auth, accesible
  directamente con su clave publicable. Revisar límites y alertas antes de escalar.
- Los buckets expirados se reutilizan al recibir otro intento. Para cuentas
  distintas sin nuevos intentos, planificar limpieza administrativa periódica
  de filas expiradas; la cuenta técnica no recibe DELETE sobre esta tabla.
  No se ha configurado un cron remoto.
- Mantener la misma clave de firma entre instancias del entorno. Una rotación
  cambia los buckets y requiere revisar el presupuesto durante la transición.

La inspección de dependencias se memoiza como máximo un minuto por instancia;
no almacena sesiones, identidades ni contadores en memoria. Las consultas reales
de sesión y de consumo del límite siguen yendo a PostgreSQL.
