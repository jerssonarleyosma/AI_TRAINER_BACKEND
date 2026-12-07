import request, { type Response } from 'supertest';
import { parseSetCookie } from 'cookie';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { AppError } from '../../src/errors/app-error.js';
import { AuthProviderError } from '../../src/errors/auth-provider-error.js';
import { mockAuthGateway } from '../fixtures/auth.js';
import { TestSessionStore } from '../fixtures/session-store.js';

const origin = 'https://ai-trainer-frontend-three.vercel.app';
const credentials = {
  email: 'owner@example.test',
  password: 'test-only-passphrase',
};
const csrfSchema = z.object({ data: z.object({ csrfToken: z.string() }) });
const errorSchema = z.object({ error: z.object({ code: z.string() }) });
const userRolesSchema = z.object({
  data: z.object({
    user: z.object({ roles: z.array(z.string()) }),
  }),
});

function errorCode(response: Response): string {
  return errorSchema.parse(response.body).error.code;
}

function cookie(response: Response, name: string): string {
  const cookies = z.array(z.string()).parse(response.headers['set-cookie']);
  const selected = cookies
    .map((value) => parseSetCookie(value))
    .find((value) => value.name === name);
  if (!selected?.value) throw new Error('Cookie de prueba ausente.');
  return `${name}=${selected.value}`;
}

function harness(mode = 'login_only') {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('APP_URL', origin);
  vi.stubEnv('AUTH_PRODUCTION_MODE', mode);
  const gateway = mockAuthGateway();
  const readiness = { check: vi.fn().mockResolvedValue(undefined) };
  const limiter = {
    consume: vi.fn().mockResolvedValue({ allowed: true, retryAfter: 900 }),
  };
  const userRoleReader = {
    getForUser: vi.fn().mockResolvedValue(['asesor']),
  };
  const app = createApp(
    { info: vi.fn(), error: vi.fn() },
    {
      authGateway: gateway,
      sessionGateway: gateway,
      sessionStore: new TestSessionStore(),
      authReadiness: readiness,
      loginRateLimiter: limiter,
      userRoleReader,
    },
  );
  return { app, gateway, readiness, limiter, userRoleReader };
}

async function csrf(app: ReturnType<typeof createApp>, session?: string) {
  const pending = request(app).get('/api/auth/csrf');
  if (session) pending.set('Cookie', session);
  const response = await pending.expect(200);
  return {
    token: csrfSchema.parse(response.body).data.csrfToken,
    cookie: [session, cookie(response, '__Host-at-csrf')]
      .filter(Boolean)
      .join('; '),
    response,
  };
}

afterEach(() => vi.unstubAllEnvs());

describe('Login limitado de producción (proveedor y almacén simulados)', () => {
  it('mantiene disabled cerrado sin siquiera conectar a PostgreSQL', async () => {
    const { app, readiness, gateway } = harness('disabled');
    const response = await request(app).get('/api/auth/me').expect(503);
    expect(errorCode(response)).toBe('AUTH_NOT_READY');
    expect(readiness.check).not.toHaveBeenCalled();
    expect(gateway.login).not.toHaveBeenCalled();
  });

  it('verify permite comprobar CSRF pero no autentica ni llama al proveedor', async () => {
    const { app, readiness, gateway, limiter } = harness('verify');
    const token = await csrf(app);
    expect(readiness.check).toHaveBeenCalledOnce();
    const response = await request(app)
      .post('/api/auth/login')
      .set('Origin', origin)
      .set('Cookie', token.cookie)
      .set('X-CSRF-Token', token.token)
      .send(credentials)
      .expect(503);
    expect(errorCode(response)).toBe('AUTH_NOT_READY');
    expect(response.headers['set-cookie']).toBeUndefined();
    await request(app).get('/api/auth/me').expect(503);
    expect(limiter.consume).not.toHaveBeenCalled();
    expect(gateway.login).not.toHaveBeenCalled();
  });

  it('falla cerrado cuando la comprobación de dependencias falla', async () => {
    const { app, readiness } = harness();
    readiness.check.mockRejectedValue(
      new AppError(503, 'AUTH_NOT_READY', 'No disponible'),
    );
    const response = await request(app).get('/api/auth/csrf').expect(503);
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it.each([
    ['post', '/register'],
    ['post', '/forgot-password'],
    ['post', '/reset-password'],
    ['get', '/confirm'],
  ] as const)('mantiene bloqueado %s %s', async (method, path) => {
    const { app, gateway, readiness } = harness();
    const response = await request(app)[method](`/api/auth${path}`).expect(503);
    expect(errorCode(response)).toBe('AUTH_NOT_READY');
    expect(gateway.register).not.toHaveBeenCalled();
    expect(gateway.requestRecovery).not.toHaveBeenCalled();
    expect(readiness.check).not.toHaveBeenCalled();
  });

  it('login, me, refresh y logout conservan cookies seguras y CSRF contextual', async () => {
    const { app, gateway, limiter, userRoleReader } = harness();
    const before = await csrf(app);
    const login = await request(app)
      .post('/api/auth/login')
      .set('Origin', origin)
      .set('Cookie', before.cookie)
      .set('X-CSRF-Token', before.token)
      .send(credentials)
      .expect(200);
    expect(limiter.consume).toHaveBeenCalledExactlyOnceWith(credentials.email);
    expect(login.text).not.toContain('test-only-access');
    const headers = z.array(z.string()).parse(login.headers['set-cookie']);
    for (const header of headers) {
      const parsed = parseSetCookie(header);
      expect(parsed.httpOnly).toBe(true);
      expect(parsed.secure).toBe(true);
      expect(parsed.sameSite).toBe('lax');
      expect(parsed.path).toBe('/');
      expect(parsed.domain).toBeUndefined();
      expect(parsed.name).toMatch(/^__Host-/);
    }
    const session = cookie(login, '__Host-at-session');
    const me = await request(app)
      .get('/api/auth/me')
      .set('Cookie', session)
      .expect(200);
    expect(me.headers['cache-control']).toBe('private, no-store');
    expect(userRolesSchema.parse(me.body).data.user.roles).toEqual(['asesor']);
    expect(userRoleReader.getForUser).toHaveBeenCalledOnce();
    await request(app)
      .post('/api/auth/refresh')
      .set('Origin', origin)
      .set('Cookie', `${session}; ${before.cookie}`)
      .set('X-CSRF-Token', before.token)
      .send({})
      .expect(403);
    const after = await csrf(app, session);
    const refresh = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', origin)
      .set('Cookie', after.cookie)
      .set('X-CSRF-Token', after.token)
      .send({})
      .expect(200);
    expect(refresh.headers['set-cookie']).toBeUndefined();
    await request(app)
      .post('/api/auth/logout')
      .set('Origin', origin)
      .set('Cookie', after.cookie)
      .set('X-CSRF-Token', after.token)
      .send({})
      .expect(204);
    expect(gateway.revokeSession).toHaveBeenCalledOnce();
    await request(app).get('/api/auth/me').set('Cookie', session).expect(401);
  });

  it.each(['https://attacker.example.test', undefined])(
    'rechaza Origin %s antes del limitador o del proveedor',
    async (value) => {
      const { app, gateway, limiter } = harness();
      const token = await csrf(app);
      const pending = request(app)
        .post('/api/auth/login')
        .set('Cookie', token.cookie)
        .set('X-CSRF-Token', token.token);
      if (value) pending.set('Origin', value);
      const response = await pending.send(credentials).expect(403);
      expect(errorCode(response)).toBe('ORIGIN_FORBIDDEN');
      expect(limiter.consume).not.toHaveBeenCalled();
      expect(gateway.login).not.toHaveBeenCalled();
    },
  );

  it('rechaza un CSRF alterado antes del limitador o del proveedor', async () => {
    const { app, gateway, limiter } = harness();
    const token = await csrf(app);
    const response = await request(app)
      .post('/api/auth/login')
      .set('Origin', origin)
      .set('Cookie', token.cookie)
      .set('X-CSRF-Token', `${token.token}alterado`)
      .send(credentials)
      .expect(403);
    expect(errorCode(response)).toBe('CSRF_INVALID');
    expect(limiter.consume).not.toHaveBeenCalled();
    expect(gateway.login).not.toHaveBeenCalled();
  });

  it('el límite devuelve 429 y Retry-After sin llamar al proveedor', async () => {
    const { app, gateway, limiter } = harness();
    limiter.consume.mockResolvedValue({ allowed: false, retryAfter: 120 });
    const token = await csrf(app);
    const response = await request(app)
      .post('/api/auth/login')
      .set('Origin', origin)
      .set('Cookie', token.cookie)
      .set('X-CSRF-Token', token.token)
      .send(credentials)
      .expect(429);
    expect(errorCode(response)).toBe('LOGIN_RATE_LIMITED');
    expect(response.headers['retry-after']).toBe('120');
    expect(gateway.login).not.toHaveBeenCalled();
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('no permite login si el limitador está indisponible', async () => {
    const { app, gateway, limiter } = harness();
    limiter.consume.mockRejectedValue(
      new AppError(503, 'AUTH_UNAVAILABLE', 'No disponible'),
    );
    const token = await csrf(app);
    await request(app)
      .post('/api/auth/login')
      .set('Origin', origin)
      .set('Cookie', token.cookie)
      .set('X-CSRF-Token', token.token)
      .send(credentials)
      .expect(503);
    expect(gateway.login).not.toHaveBeenCalled();
  });

  it('no entrega cookie cuando Supabase rechaza las credenciales', async () => {
    const { app, gateway } = harness();
    gateway.login.mockRejectedValue(new AuthProviderError('credentials'));
    const token = await csrf(app);
    const response = await request(app)
      .post('/api/auth/login')
      .set('Origin', origin)
      .set('Cookie', token.cookie)
      .set('X-CSRF-Token', token.token)
      .send(credentials)
      .expect(401);
    expect(response.headers['set-cookie']).toBeUndefined();
  });
});
