# Despliegue y activación de exámenes — 14-12-2026

## Estado actual: backend habilitado; tiempos pendientes

Tras autorización y confirmación del usuario de
`enabled=true, integrations_ready=true` en SQL:

- Se guardó `EXAMS_ENABLED=true` únicamente para Production.
- Se desplegó `dpl_GQQTEhypLP5GeocsHRaALTAxPXpZ`, estado READY, en la misma URL.
- No se cambiaron las demás variables ni se ejecutó SQL desde el agente.
- No se configuraron tiempos ni se modificaron preguntas o respuestas:
  el usuario eligió configurarlos desde la vista de formador.
- Health directo y por proxy: HTTP 200.
- Preview de exámenes sin sesión, directo y por proxy: HTTP 401
  `SESSION_INVALID`, ya no 503 por flag apagado.
- Auth/me sin sesión: HTTP 401; GET CSRF por proxy: HTTP 200.
- La variable Production se volvió a comprobar: `EXAMS_ENABLED=true`.

Estas pruebas usaron GET sin sesión: verifican disponibilidad y autenticación
requerida, no demuestran que un examen real haya comenzado o que todos los
tiempos estén configurados. No hubo llamadas a OpenAI, login real ni intento.
El formador debe configurar tiempos y el asesor comprobar preview `ready=true`
antes de iniciar. Si el frontend no muestra esos controles, hay que integrar
los contratos de `exam-checkpoints.md`, no inventar tiempos desde SQL.

## Despliegue anterior: exámenes desactivados

- Backend desplegado desde el árbol local mediante Vercel CLI.
- Despliegue: `dpl_5ZnbPED2WyeNjFfsPcLcghAhz6Dq`, estado READY, Production.
- URL: https://ai-trainer-backend-gray.vercel.app
- `EXAMS_ENABLED=false` guardado explícitamente en Production y también enviado
  como variable del despliegue. No se cambiaron las demás variables.
- No se ejecutó SQL ni se modificaron datos, usuarios, asignaciones o permisos.
- No se activaron exámenes. No se crearon commits ni se hizo push.

El usuario había aplicado los tres parches desde SQL Editor y compartió la
comprobación `enabled=false`, `integrations_ready=true`, con preview y
configuración de checkpoints instalados. Esa comprobación es anterior a este
despliegue; no se consultó ni alteró SQL durante el despliegue.

## Verificaciones realizadas

- 266 pruebas Vitest correctas.
- Typecheck, lint, formato y build correctos.
- Health directo del backend: HTTP 200.
- Health por proxy del frontend: HTTP 200.
- Preview de exámenes, directo y por proxy, con UUID ficticio: HTTP 503,
  `EXAMS_NOT_READY`, conforme a la desactivación.
- GET `/api/auth/me` sin cookies por proxy: HTTP 401 `SESSION_INVALID`.
- GET `/api/auth/csrf` por proxy: HTTP 200 y cookie Secure con prefijo `__Host-`.
  No se registraron valores de cookies ni secretos.
- La configuración Production de Vercel se comprobó nuevamente:
  `EXAMS_ENABLED=false`.

Las comprobaciones remotas usaron solo GET. No hubo login real, intentos,
guardado de respuestas, ingesta ni llamadas a OpenAI. La prueba CSRF no verifica
un flujo completo de login/cookies del navegador.

## Secuencia de habilitación (completada posteriormente, salvo tiempos)

La instalación de SQL y el deploy no bastan para presentar exámenes:
mantener el frontend mostrando indisponibilidad mientras el motor está apagado.
Se necesita coordinar activación SQL/backend y configurar los tiempos del banco
y checkpoints desde un formador autorizado. No inventar tiempos ni usar los de
las lecciones. Antes del primer intento exigir preview `ready=true`.

No activar un solo interruptor ni tratar el 503 actual como una regresión del
chat RAG. Para el contrato del frontend ver `exam-checkpoints.md` y
`final-exams.md`.
