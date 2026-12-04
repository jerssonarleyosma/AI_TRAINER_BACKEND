import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { SupabaseAuthRepository } from '../../src/repositories/auth.repository.js';
import { testIdentity } from '../fixtures/auth.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

// Claves efímeras solo de prueba. La aplicación jamás emite JWT.
const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
});
const jwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: 'phase5-test-only',
  alg: 'ES256',
  use: 'sig',
};
const identity = testIdentity();
const user = {
  id: identity.user.id,
  email: identity.user.email,
  email_confirmed_at: identity.user.emailConfirmedAt,
  aud: 'authenticated',
  created_at: '2026-01-01T00:00:00Z',
  app_metadata: {},
  user_metadata: {},
};

function token(
  overrides: Record<string, unknown> = {},
  invalidSignature = false,
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: jwk.kid }),
  ).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: `${testSupabaseEnvironment.SUPABASE_URL}/auth/v1`,
      sub: user.id,
      aud: 'authenticated',
      role: 'authenticated',
      session_id: identity.sessionId,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      ...overrides,
    }),
  ).toString('base64url');
  const signature = invalidSignature
    ? Buffer.alloc(64)
    : sign('sha256', Buffer.from(`${header}.${payload}`), {
        key: privateKey,
        dsaEncoding: 'ieee-p1363',
      });
  return `${header}.${payload}.${signature.toString('base64url')}`;
}

function repository() {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((input) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    return Promise.resolve(
      Response.json(
        url.endsWith('/.well-known/jwks.json') ? { keys: [jwk] } : user,
      ),
    );
  });
  return {
    fetch,
    gateway: new SupabaseAuthRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    ),
  };
}

describe('Verificación criptográfica mediante getClaims oficial', () => {
  it('acepta una firma ES256 válida y devuelve solo identidad segura', async () => {
    const { gateway } = repository();
    const verified = await gateway.verifyAccessToken(token());
    expect(verified.user).toEqual(identity.user);
    expect(verified.sessionId).toBe(identity.sessionId);
  });

  it.each([
    { exp: 1 },
    { iss: 'https://evil.example.test/auth/v1' },
    { aud: 'service_role' },
    { role: 'service_role' },
    { sub: 'invalid-uuid' },
    { session_id: 'invalid-uuid' },
    { iat: -1 },
    {
      iat: Math.floor(Date.now() / 1000) + 20,
      exp: Math.floor(Date.now() / 1000) + 10,
    },
    { iat: Math.floor(Date.now() / 1000) + 600 },
    { nbf: Math.floor(Date.now() / 1000) + 600 },
  ])('rechaza expiración y claims no permitidos', async (claims) => {
    const { gateway } = repository();
    await expect(
      gateway.verifyAccessToken(token(claims)),
    ).rejects.toMatchObject({ reason: 'invalid_session' });
  });

  it('rechaza firma falsa aunque el payload sea decodificable', async () => {
    const { gateway } = repository();
    await expect(
      gateway.verifyAccessToken(token({}, true)),
    ).rejects.toMatchObject({ reason: 'invalid_session' });
  });

  it('rechaza tokens malformados sin tratarlos como identidades', async () => {
    const { gateway } = repository();
    await expect(gateway.verifyAccessToken('not-a-jwt')).rejects.toMatchObject({
      reason: 'invalid_session',
    });
  });

  it('consulta Auth tras validar firma y rechaza una identidad eliminada', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation((input) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        return Promise.resolve(
          url.endsWith('/.well-known/jwks.json')
            ? Response.json({ keys: [jwk] })
            : Response.json(
                { code: 'user_not_found', msg: 'test-only-deleted' },
                { status: 401 },
              ),
        );
      });
    const gateway = new SupabaseAuthRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );
    await expect(gateway.verifyAccessToken(token())).rejects.toMatchObject({
      reason: 'invalid_session',
    });
    expect(
      fetch.mock.calls.some(
        ([url]) => typeof url === 'string' && url.endsWith('/auth/v1/user'),
      ),
    ).toBe(true);
  });
});
