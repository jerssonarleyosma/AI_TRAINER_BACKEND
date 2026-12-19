import request from 'supertest';
import { parseSetCookie } from 'cookie';
import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { AuthProviderError } from '../../src/errors/auth-provider-error.js';
import { PostgresSessionRepository } from '../../src/repositories/session.repository.js';
import { SessionCrypto } from '../../src/utils/session-crypto.js';
import {
  mockAuthGateway,
  testIdentity,
  testSession,
} from '../fixtures/auth.js';
import { testSessionEnvironment } from '../fixtures/env.js';
import { TestSessionStore } from '../fixtures/session-store.js';
import { SessionStoreError } from '../../src/errors/session-store-error.js';

const csrfSchema = z.object({ data: z.object({ csrfToken: z.string() }) });
const credentials = {
  email: 'owner@example.test',
  password: 'test-only-passphrase',
};

async function harness(roles = ['admin']) {
  const gateway = mockAuthGateway();
  const store = new TestSessionStore();
  const dashboard = {
    getSummary: vi.fn().mockResolvedValue({
      userCount: 35,
      documentCount: 9,
      sessionsToday: 6,
    }),
  };
  const directory = {
    getRoleCounts: vi.fn().mockResolvedValue([
      { role: 'admin', userCount: 2 },
      { role: 'formador', userCount: 1 },
      { role: 'asesor', userCount: 0 },
    ]),
    getUsersForRole: vi.fn().mockResolvedValue([
      {
        id: '00000000-0000-4000-8000-000000000003',
        firstName: 'JERSSON',
        lastName: 'OSMA',
        avatarUrl: 'https://example.com/avatar.png',
      },
    ]),
    setUserRole: vi.fn(),
    createUser: vi.fn(),
    deleteUser: vi.fn(),
  };
  const app = createApp(
    { info: vi.fn(), error: vi.fn() },
    {
      authGateway: gateway,
      sessionGateway: gateway,
      sessionStore: store,
      userRoleReader: {
        getForUser: vi.fn().mockResolvedValue(roles),
      },
      adminDashboard: dashboard,
      adminRoleDirectory: directory,
    },
  );
  const agent = request.agent(app);
  const csrf = async () =>
    csrfSchema.parse((await agent.get('/api/auth/csrf').expect(200)).body).data
      .csrfToken;
  const before = await csrf();
  const login = await agent
    .post('/api/auth/login')
    .set('Origin', 'http://localhost:3000')
    .set('X-CSRF-Token', before)
    .send(credentials)
    .expect(200);
  const header = z
    .array(z.string())
    .parse(login.headers['set-cookie'])
    .map((value) => parseSetCookie(value))
    .find((value) => value.name === 'at-session');
  if (!header?.value) throw new Error('Cookie ausente');
  return {
    app,
    agent,
    gateway,
    store,
    csrf,
    before,
    cookie: header.value,
    dashboard,
    directory,
  };
}

describe('API de sesiones', () => {
  it('entrega los conteos agregados del resumen solo a administradores', async () => {
    const { agent, dashboard } = await harness();
    const response = await agent
      .get(
        '/api/admin/summary?start=2026-12-09T05%3A00%3A00.000Z&end=2026-12-10T05%3A00%3A00.000Z',
      )
      .expect(200);

    expect(response.body).toEqual({
      success: true,
      data: { userCount: 35, documentCount: 9, sessionsToday: 6 },
      message: 'Resumen administrativo',
    });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(dashboard.getSummary).toHaveBeenCalledWith(
      testSession().accessToken,
      new Date('2026-12-09T05:00:00.000Z'),
      new Date('2026-12-10T05:00:00.000Z'),
    );
  });

  it('deniega el resumen administrativo a otros roles', async () => {
    const { agent, dashboard } = await harness(['formador']);

    await agent
      .get(
        '/api/admin/summary?start=2026-12-09T05%3A00%3A00.000Z&end=2026-12-10T05%3A00%3A00.000Z',
      )
      .expect(403);
    expect(dashboard.getSummary).not.toHaveBeenCalled();
  });

  it('rechaza rangos que no corresponden a un día local', async () => {
    const { agent, dashboard } = await harness();

    await agent
      .get(
        '/api/admin/summary?start=2026-12-09T05%3A00%3A00.000Z&end=2026-12-09T06%3A00%3A00.000Z',
      )
      .expect(422);
    expect(dashboard.getSummary).not.toHaveBeenCalled();
  });

  it('solo expone conteos y usuarios de roles a administradores', async () => {
    const { agent, directory } = await harness();

    const counts = await agent.get('/api/admin/roles').expect(200);
    expect(counts.body).toMatchObject({
      data: {
        roles: [
          { role: 'admin', userCount: 2 },
          { role: 'formador', userCount: 1 },
          { role: 'asesor', userCount: 0 },
        ],
      },
    });

    const users = await agent
      .get('/api/admin/roles/formador/users')
      .expect(200);
    expect(users.body).toMatchObject({
      data: {
        users: [
          {
            id: '00000000-0000-4000-8000-000000000003',
            firstName: 'JERSSON',
            lastName: 'OSMA',
            avatarUrl: 'https://example.com/avatar.png',
          },
        ],
      },
    });
    expect(directory.getUsersForRole).toHaveBeenCalledWith(
      'formador',
      testSession().accessToken,
    );
  });

  it('rechaza roles que no son parte del panel de administración', async () => {
    const { agent, directory } = await harness();

    await agent.get('/api/admin/roles/user/users').expect(422);
    expect(directory.getUsersForRole).not.toHaveBeenCalled();
  });

  it('me devuelve identidad y roles, nunca tokens, hashes ni metadata', async () => {
    const { agent } = await harness();
    const response = await agent.get('/api/auth/me').expect(200);
    expect(response.body).toEqual({
      success: true,
      data: { user: { ...testIdentity().user, roles: ['admin'] } },
      message: 'Usuario autenticado',
    });
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.text).not.toContain(testSession().accessToken);
  });

  it('rechaza ausencia de sesión y cookies heredadas o inventadas', async () => {
    const { app } = await harness();
    await request(app).get('/api/auth/me').expect(401);
    await request(app)
      .get('/api/auth/me')
      .set('Cookie', 'at-access=forged; at-refresh=forged')
      .expect(401);
    await request(app)
      .get('/api/auth/me')
      .set('Cookie', 'at-session=forged')
      .expect(401);
  });

  it('vincula CSRF al contexto y exige obtener uno nuevo tras login', async () => {
    const { agent, before, csrf } = await harness();
    await agent
      .post('/api/auth/refresh')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', before)
      .send({})
      .expect(403);
    const token = await csrf();
    await agent
      .post('/api/auth/refresh')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({})
      .expect(200);
  });

  it('no renueva prematuramente ni reescribe cookies durante refresh', async () => {
    const { agent, gateway, csrf } = await harness();
    const token = await csrf();
    const response = await agent
      .post('/api/auth/refresh')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({})
      .expect(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(gateway.refreshSession).not.toHaveBeenCalled();
  });

  it('renueva desde PostgreSQL lógico incluso cuando el JWT almacenado expiró', async () => {
    const { agent, gateway, store, csrf } = await harness();
    const row = [...store.rows.values()][0]!;
    const crypto = new SessionCrypto(
      testSessionEnvironment.SESSION_ENCRYPTION_KEY,
    );
    row.encryptedTokens = crypto.encrypt(
      { ...testSession(), expiresAt: 1 },
      row.id,
      'login',
    );
    await agent.get('/api/auth/me').expect(401);
    const token = await csrf();
    const response = await agent
      .post('/api/auth/refresh')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({})
      .expect(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(gateway.refreshSession).toHaveBeenCalledExactlyOnceWith(
      testSession().refreshToken,
    );
    await agent.get('/api/auth/me').expect(200);
  });

  it('logout revoca oficialmente, borra cookies y bloquea su reutilización', async () => {
    const { agent, app, gateway, csrf, cookie } = await harness();
    const token = await csrf();
    const response = await agent
      .post('/api/auth/logout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({})
      .expect(204);
    expect(response.text).toBe('');
    expect(
      z
        .array(z.string())
        .parse(response.headers['set-cookie'])
        .every((value) => value.includes('Max-Age=0')),
    ).toBe(true);
    expect(gateway.revokeSession).toHaveBeenCalledExactlyOnceWith(
      testSession().accessToken,
    );
    await request(app)
      .get('/api/auth/me')
      .set('Cookie', `at-session=${cookie}`)
      .expect(401);
  });

  it('falla cerrado ante revocación externa, corrupción o JWT inválido', async () => {
    const { agent, store, gateway } = await harness();
    const row = [...store.rows.values()][0]!;
    row.providerActive = false;
    await agent.get('/api/auth/me').expect(401);
    row.providerActive = true;
    gateway.verifyAccessToken.mockRejectedValueOnce(
      new AuthProviderError('invalid_session'),
    );
    await agent.get('/api/auth/me').expect(401);
    row.encryptedTokens = 'corrupted';
    await agent.get('/api/auth/me').expect(503);
  });

  it('no borra cookies por fallos transitorios de Auth', async () => {
    const { agent, gateway } = await harness();
    gateway.verifyAccessToken.mockRejectedValueOnce(
      new AuthProviderError('unavailable'),
    );
    const response = await agent.get('/api/auth/me').expect(503);
    expect(response.headers['set-cookie']).toBeUndefined();
    await agent.get('/api/auth/me').expect(200);
  });

  it('rechaza JSON con tokens o identificadores elegidos por el cliente', async () => {
    const { agent, csrf } = await harness();
    const token = await csrf();
    await agent
      .post('/api/auth/refresh')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ refreshToken: 'forged' })
      .expect(422);
  });

  it('sin almacenamiento configurado rechaza login antes de contactar Auth', async () => {
    const gateway = mockAuthGateway();
    const app = createApp(
      { info: vi.fn(), error: vi.fn() },
      {
        authGateway: gateway,
        sessionGateway: gateway,
        sessionStore: new PostgresSessionRepository(null),
      },
    );
    const agent = request.agent(app);
    const csrf = csrfSchema.parse((await agent.get('/api/auth/csrf')).body).data
      .csrfToken;
    await agent
      .post('/api/auth/login')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', csrf)
      .send(credentials)
      .expect(503);
    expect(gateway.login).not.toHaveBeenCalled();
  });

  it('un bloqueo ocupado devuelve 409 con Retry-After y no borra cookies', async () => {
    const { agent, store, csrf } = await harness();
    const token = await csrf();
    vi.spyOn(store, 'locked').mockRejectedValueOnce(
      new SessionStoreError('busy'),
    );
    const response = await agent
      .post('/api/auth/logout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({})
      .expect(409);
    expect(response.headers['retry-after']).toBe('1');
    expect(response.headers['set-cookie']).toBeUndefined();
    await agent.get('/api/auth/me').expect(200);
  });

  it('reset ocupado conserva el contexto y logout cancela login y recuperación', async () => {
    const { agent, gateway, store, csrf } = await harness();
    let token = await csrf();
    await agent
      .post('/api/auth/forgot-password')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ email: credentials.email })
      .expect(200);
    const redirect = gateway.requestRecovery.mock.calls[0]?.[1];
    if (!redirect) throw new Error('Falta callback de prueba');
    const callback = new URL(redirect);
    callback.searchParams.set('token_hash', 'test-only-recovery-hash');
    await agent.get(`${callback.pathname}${callback.search}`).expect(200);
    token = await csrf();
    vi.spyOn(store, 'locked').mockRejectedValueOnce(
      new SessionStoreError('busy'),
    );
    const busy = await agent
      .post('/api/auth/reset-password')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ password: 'test-only-new-password' })
      .expect(409);
    expect(busy.headers['set-cookie']).toBeUndefined();
    expect(gateway.resetPassword).not.toHaveBeenCalled();
    await agent
      .post('/api/auth/logout')
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({})
      .expect(204);
    expect(gateway.revokeSession).toHaveBeenCalledTimes(2);
    expect(
      [...store.rows.values()].every(
        (row) => row.revoked && row.encryptedTokens === null,
      ),
    ).toBe(true);
  });
});
