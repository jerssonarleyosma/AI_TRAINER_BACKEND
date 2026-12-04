import request from 'supertest';
import type { Response } from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { AuthProviderError } from '../../src/errors/auth-provider-error.js';
import { mockAuthGateway, testSession } from '../fixtures/auth.js';
import { TestSessionStore } from '../fixtures/session-store.js';

const credentials = {
  email: 'owner@example.test',
  password: 'test-only-passphrase',
};
const csrfResponseSchema = z.object({
  data: z.object({ csrfToken: z.string() }),
});

function setCookies(response: Response): string[] {
  return z.array(z.string()).parse(response.headers['set-cookie']);
}

async function harness() {
  const gateway = mockAuthGateway();
  const log = { info: vi.fn(), error: vi.fn() };
  const app = createApp(log, {
    authGateway: gateway,
    sessionGateway: gateway,
    sessionStore: new TestSessionStore(),
  });
  const agent = request.agent(app);
  const response = await agent.get('/api/auth/csrf').expect(200);
  const csrf = csrfResponseSchema.parse(response.body).data.csrfToken;
  return { app, agent, gateway, log, csrf };
}

function recoveryUrl(gateway: ReturnType<typeof mockAuthGateway>): URL {
  const redirect = gateway.requestRecovery.mock.calls[0]?.[1];
  if (!redirect) throw new Error('La recuperación no fue solicitada');
  const url = new URL(redirect);
  url.searchParams.set('token_hash', 'test-only-recovery-hash');
  return url;
}

afterEach(() => vi.unstubAllEnvs());

describe('Autenticación por correo (proveedor simulado)', () => {
  it('registra sin devolver tokens ni metadata', async () => {
    const { agent, gateway, csrf } = await harness();
    const response = await agent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send(credentials)
      .expect(201);
    expect(response.body).toEqual({
      success: true,
      data: null,
      message: 'Si el registro procede, recibirás un correo de confirmación',
    });
    expect(gateway.register).toHaveBeenCalledExactlyOnceWith(
      credentials,
      'http://localhost:3000/api/auth/confirm?type=signup',
    );
  });

  it('responde igual ante un correo ya registrado', async () => {
    const { agent, gateway, csrf } = await harness();
    const send = () =>
      agent
        .post('/api/auth/register')
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', csrf)
        .send(credentials);
    const first = await send().expect(201);
    gateway.register.mockRejectedValueOnce(new AuthProviderError('conflict'));
    const second = await send().expect(201);
    expect(second.body).toEqual(first.body);
  });

  it('login escribe una cookie opaca HttpOnly sin enviar tokens al navegador', async () => {
    const { agent, csrf } = await harness();
    const response = await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send(credentials)
      .expect(200);
    expect(response.body).toEqual({
      success: true,
      data: null,
      message: 'Sesión iniciada',
    });
    const cookies = setCookies(response);
    expect(cookies.find((value) => value.startsWith('at-session='))).toContain(
      'HttpOnly',
    );
    expect(
      cookies.some((value) => value.includes(testSession().accessToken)),
    ).toBe(false);
    expect(
      cookies.some((value) => value.includes(testSession().refreshToken)),
    ).toBe(false);
    expect(
      cookies.every(
        (value) => value.includes('Path=/') && value.includes('SameSite=Lax'),
      ),
    ).toBe(true);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.text).not.toContain(testSession().accessToken);
    expect(response.text).not.toContain(testSession().refreshToken);
  });

  it('oculta errores de credenciales', async () => {
    const { agent, gateway, csrf } = await harness();
    gateway.login.mockRejectedValueOnce(new AuthProviderError('credentials'));
    const response = await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send(credentials)
      .expect(401);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: 'INVALID_CREDENTIALS',
        message: 'Correo o contraseña incorrectos',
      },
    });
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('rechaza elevación de rol y redirecciones en el body', async () => {
    const { agent, gateway, csrf } = await harness();
    await agent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ ...credentials, role: 'admin' })
      .expect(422);
    await agent
      .post('/api/auth/register')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ ...credentials, redirectTo: 'https://evil.test' })
      .expect(422);
    expect(gateway.register).not.toHaveBeenCalled();
  });

  it('rechaza CSRF faltante o incorrecto antes de llamar al proveedor', async () => {
    const { agent, gateway } = await harness();
    for (const csrf of ['', 'forged']) {
      await agent
        .post('/api/auth/login')
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', csrf)
        .send(credentials)
        .expect(403);
    }
    expect(gateway.login).not.toHaveBeenCalled();
  });

  it.each([undefined, 'https://evil.test', 'null'])(
    'rechaza un Origin no permitido',
    async (origin) => {
      const { agent, gateway, csrf } = await harness();
      const operation = agent
        .post('/api/auth/login')
        .set('X-CSRF-Token', csrf)
        .send(credentials);
      if (origin) operation.set('Origin', origin);
      await operation.expect(403);
      expect(gateway.login).not.toHaveBeenCalled();
    },
  );

  it('no acepta formularios simples ni Fetch Metadata cross-site', async () => {
    const { agent, csrf, gateway } = await harness();
    await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .type('form')
      .send(credentials)
      .expect(415);
    await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .set('Sec-Fetch-Site', 'cross-site')
      .send(credentials)
      .expect(403);
    expect(gateway.login).not.toHaveBeenCalled();
  });

  it('confirma el correo sin iniciar sesión en el navegador', async () => {
    const { app, gateway } = await harness();
    const response = await request(app)
      .get('/api/auth/confirm')
      .query({ type: 'signup', token_hash: 'test-only-signup-hash' })
      .expect(200);
    expect(gateway.confirmSignup).toHaveBeenCalledExactlyOnceWith(
      'test-only-signup-hash',
    );
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['location']).toBeUndefined();
  });

  it('rechaza enlaces inválidos, reutilizados o con redirects arbitrarios', async () => {
    const { app, gateway } = await harness();
    await request(app)
      .get('/api/auth/confirm')
      .query({
        type: 'signup',
        token_hash: 'test-only-hash',
        next: 'https://evil.test',
      })
      .expect(422);
    gateway.confirmSignup.mockRejectedValueOnce(
      new AuthProviderError('invalid_link'),
    );
    const response = await request(app)
      .get('/api/auth/confirm')
      .query({ type: 'signup', token_hash: 'used-test-hash' })
      .expect(400);
    expect(response.body).toMatchObject({
      error: { code: 'INVALID_AUTH_LINK' },
    });
  });

  it('forgot-password no expone si la cuenta existe', async () => {
    const { agent, gateway, csrf } = await harness();
    const send = () =>
      agent
        .post('/api/auth/forgot-password')
        .set('Origin', 'http://localhost:3000')
        .set('X-CSRF-Token', csrf)
        .send({ email: credentials.email });
    const first = await send().expect(200);
    gateway.requestRecovery.mockRejectedValueOnce(
      new AuthProviderError('not_found'),
    );
    const second = await send().expect(200);
    expect(second.body).toEqual(first.body);
  });

  it('verifica recuperación en el navegador iniciador y permite cambiar contraseña', async () => {
    const { agent, gateway, csrf } = await harness();
    await agent
      .post('/api/auth/forgot-password')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ email: credentials.email })
      .expect(200);
    const url = recoveryUrl(gateway);
    const confirmed = await agent
      .get(`${url.pathname}${url.search}`)
      .expect(200);
    expect(confirmed.text).not.toContain(testSession().accessToken);
    expect(
      setCookies(confirmed).find((value) => value.startsWith('at-recovery=')),
    ).toContain('HttpOnly');
    const recoveryCsrf = csrfResponseSchema.parse(
      (await agent.get('/api/auth/csrf').expect(200)).body,
    ).data.csrfToken;
    const reset = await agent
      .post('/api/auth/reset-password')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', recoveryCsrf)
      .send({ password: 'test-only-new-passphrase' })
      .expect(200);
    expect(gateway.resetPassword).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        accessToken: testSession().accessToken,
        refreshToken: testSession().refreshToken,
      }),
      'test-only-new-passphrase',
    );
    expect(
      setCookies(reset).every((value) => value.includes('Max-Age=0')),
    ).toBe(true);
  });

  it('no consume el enlace de recuperación sin su cookie de contexto', async () => {
    const { app, agent, gateway, csrf } = await harness();
    await agent
      .post('/api/auth/forgot-password')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send({ email: credentials.email })
      .expect(200);
    const url = recoveryUrl(gateway);
    await request(app).get(`${url.pathname}${url.search}`).expect(403);
    expect(gateway.confirmRecovery).not.toHaveBeenCalled();
  });

  it('no permite reset con una sesión normal', async () => {
    const { agent, gateway, csrf } = await harness();
    await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send(credentials)
      .expect(200);
    const sessionCsrf = csrfResponseSchema.parse(
      (await agent.get('/api/auth/csrf').expect(200)).body,
    ).data.csrfToken;
    await agent
      .post('/api/auth/reset-password')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', sessionCsrf)
      .send({ password: 'test-only-new-passphrase' })
      .expect(401);
    expect(gateway.resetPassword).not.toHaveBeenCalled();
  });

  it('propaga límites globales del proveedor sin registrar credenciales', async () => {
    const { agent, gateway, csrf, log } = await harness();
    gateway.login.mockRejectedValueOnce(new AuthProviderError('rate_limit'));
    await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send(credentials)
      .expect(429);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('oculta errores internos del proveedor', async () => {
    const { agent, gateway, csrf, log } = await harness();
    gateway.login.mockRejectedValueOnce(new Error('private-database-password'));
    const response = await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send(credentials)
      .expect(500);
    expect(response.text).not.toContain('private-database-password');
    expect(log.error).toHaveBeenCalledExactlyOnceWith({
      event: 'request_failed',
      statusCode: 500,
    });
  });

  it('bloquea autenticación en producción sin afectar health', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('APP_URL', 'https://app.example.test');
    const gateway = mockAuthGateway();
    const app = createApp(
      { info: vi.fn(), error: vi.fn() },
      { authGateway: gateway },
    );
    await request(app).get('/api/auth/csrf').expect(503);
    await request(app).post('/api/auth/register').send(credentials).expect(503);
    await request(app).get('/api/health').expect(200);
    expect(gateway.register).not.toHaveBeenCalled();
  });
});
