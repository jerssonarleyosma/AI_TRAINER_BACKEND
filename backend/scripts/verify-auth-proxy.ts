import { parseSetCookie } from 'cookie';
import { z } from 'zod';

const errorSchema = z.object({ error: z.object({ code: z.string() }) });
const csrfSchema = z.object({ data: z.object({ csrfToken: z.string() }) });
let stage = 'origen_https';

try {
  const target = new URL(process.argv[2] ?? '');
  if (
    target.protocol !== 'https:' ||
    target.username ||
    target.password ||
    target.pathname !== '/' ||
    target.search ||
    target.hash
  ) {
    throw new Error('Se requiere el origen HTTPS del frontend.');
  }
  const origin = target.origin;
  const send = (path: string, init?: RequestInit) =>
    fetch(`${origin}/api/auth${path}`, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  const expectError = async (
    response: globalThis.Response,
    status: number,
    code: string,
  ) => {
    if (
      response.status !== status ||
      errorSchema.parse(await response.json()).error.code !== code
    ) {
      throw new Error('Respuesta inesperada.');
    }
  };
  stage = 'sesiones_bloqueadas';
  await expectError(await send('/me'), 503, 'AUTH_NOT_READY');
  stage = 'csrf_y_cookie';
  const response = await send('/csrf');
  if (
    response.status !== 200 ||
    !response.headers.get('Cache-Control')?.includes('no-store')
  ) {
    throw new Error('CSRF no disponible en modo verify.');
  }
  const token = csrfSchema.parse(await response.json()).data.csrfToken;
  const cookies = response.headers
    .getSetCookie()
    .map((header) => parseSetCookie(header));
  const cookie = cookies.find((value) => value.name === '__Host-at-csrf');
  if (
    !cookie ||
    cookie.value !== token ||
    cookie.httpOnly !== true ||
    cookie.secure !== true ||
    cookie.sameSite !== 'lax' ||
    cookie.path !== '/' ||
    cookie.domain !== undefined
  ) {
    throw new Error('Cookie insegura o no reenviada por el proxy.');
  }
  const body = JSON.stringify({
    email: 'probe@example.invalid',
    password: 'verification-only-not-a-real-password',
  });
  const post = (requestOrigin?: string, csrf?: string) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Cookie: `${cookie.name}=${cookie.value}`,
    };
    if (requestOrigin) headers['Origin'] = requestOrigin;
    if (csrf) headers['X-CSRF-Token'] = csrf;
    return send('/login', { method: 'POST', headers, body });
  };
  stage = 'origin_ajeno';
  await expectError(
    await post('https://attacker.invalid', token),
    403,
    'ORIGIN_FORBIDDEN',
  );
  stage = 'origin_ausente';
  await expectError(await post(undefined, token), 403, 'ORIGIN_FORBIDDEN');
  stage = 'csrf_ausente';
  await expectError(await post(origin), 403, 'CSRF_INVALID');
  stage = 'csrf_alterado';
  await expectError(
    await post(origin, `${token}alterado`),
    403,
    'CSRF_INVALID',
  );
  stage = 'login_permanece_bloqueado';
  await expectError(await post(origin, token), 503, 'AUTH_NOT_READY');
  stage = 'registro_y_recuperacion_bloqueados';
  for (const path of ['/register', '/forgot-password', '/reset-password']) {
    await expectError(
      await send(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }),
      503,
      'AUTH_NOT_READY',
    );
  }
  console.info(
    JSON.stringify({
      success: true,
      check: 'auth_proxy_verify',
      message:
        'Proxy, atributos de cookie, Origin y CSRF verificados. Login permanece bloqueado; no se usaron credenciales reales.',
    }),
  );
} catch {
  console.error(
    JSON.stringify({
      success: false,
      check: stage,
      message:
        'La comprobación no pasó. Mantener Auth bloqueada. No compartir cookies ni tokens.',
    }),
  );
  process.exitCode = 1;
}
