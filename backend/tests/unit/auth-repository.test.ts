import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { SupabaseAuthRepository } from '../../src/repositories/auth.repository.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';
import { testSession } from '../fixtures/auth.js';

const credentials = {
  email: 'owner@example.test',
  password: 'test-only-passphrase',
};
const user = {
  id: '00000000-0000-4000-8000-000000000002',
  email: credentials.email,
  aud: 'authenticated',
  role: 'authenticated',
  email_confirmed_at: '2026-01-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  app_metadata: {},
  user_metadata: {},
};

function sessionPayload() {
  const session = testSession();
  return {
    access_token: session.accessToken,
    refresh_token: session.refreshToken,
    expires_at: session.expiresAt,
    expires_in: 3600,
    token_type: 'bearer',
    user,
  };
}

function response(body: unknown, status = 200): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function repository(mockFetch: typeof fetch) {
  return new SupabaseAuthRepository(
    parseEnvironment(testSupabaseEnvironment),
    mockFetch,
  );
}

describe('Adaptador Supabase Auth con HTTP simulado', () => {
  it('registro envía solo credenciales y callback controlado al SDK oficial', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ user, session: null }));
    await repository(mockFetch).register(
      credentials,
      'http://localhost:3000/api/auth/confirm?type=signup',
    );
    const [url, options] = mockFetch.mock.calls[0]!;
    expect(url).toEqual(expect.stringContaining('/auth/v1/signup'));
    expect(options?.body).toEqual(expect.stringContaining(credentials.email));
    expect(options?.body).not.toEqual(expect.stringContaining('"role"'));
    expect(options?.body).not.toEqual(expect.stringContaining('service_role'));
  });

  it('login usa el endpoint oficial y devuelve tokens solo a la capa interna', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response(sessionPayload()));
    const result = await repository(mockFetch).login(credentials);
    expect(result.accessToken).toBe(testSession().accessToken);
    expect(result.refreshToken).toBe(testSession().refreshToken);
    expect(mockFetch.mock.calls[0]?.[0]).toEqual(
      expect.stringContaining('/auth/v1/token?grant_type=password'),
    );
  });

  it('login rechaza cuentas no confirmadas y revoca la sesión recibida', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response({
          ...sessionPayload(),
          user: { ...user, email_confirmed_at: undefined },
        }),
      )
      .mockResolvedValueOnce(response(null, 204));
    await expect(
      repository(mockFetch).login(credentials),
    ).rejects.toMatchObject({ reason: 'credentials' });
    expect(mockFetch.mock.calls[1]?.[0]).toEqual(
      expect.stringContaining('/auth/v1/logout?scope=local'),
    );
  });

  it('detecta una configuración con autoconfirmación activada', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(sessionPayload()))
      .mockResolvedValueOnce(response(null, 204));
    await expect(
      repository(mockFetch).register(
        credentials,
        'http://localhost:3000/api/auth/confirm?type=signup',
      ),
    ).rejects.toMatchObject({ reason: 'configuration' });
  });

  it('no filtra el mensaje crudo de credenciales del proveedor', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response(
          { code: 'invalid_credentials', msg: 'private-provider-detail' },
          400,
        ),
      );
    const result = repository(mockFetch).login(credentials);
    await expect(result).rejects.toMatchObject({ reason: 'credentials' });
    await expect(result).rejects.not.toThrow('private-provider-detail');
  });

  it('confirmación usa verifyOtp y revoca la sesión de confirmación', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(sessionPayload()))
      .mockResolvedValueOnce(response(null, 204));
    await repository(mockFetch).confirmSignup('test-only-hash');
    expect(mockFetch.mock.calls[0]?.[0]).toEqual(
      expect.stringContaining('/auth/v1/verify'),
    );
    expect(mockFetch.mock.calls[0]?.[1]?.body).toEqual(
      expect.stringContaining('"type":"signup"'),
    );
    expect(mockFetch.mock.calls[1]?.[0]).toEqual(
      expect.stringContaining('/auth/v1/logout?scope=local'),
    );
  });

  it('recuperación usa el tipo recovery y conserva la sesión internamente', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response(sessionPayload()));
    const session =
      await repository(mockFetch).confirmRecovery('test-only-hash');
    expect(session.accessToken).toBe(testSession().accessToken);
    expect(mockFetch.mock.calls[0]?.[1]?.body).toEqual(
      expect.stringContaining('"type":"recovery"'),
    );
  });

  it('reset verifica JWT y refresh antes de updateUser y signOut global', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(user))
      .mockResolvedValueOnce(response(sessionPayload()))
      .mockResolvedValueOnce(response(user))
      .mockResolvedValueOnce(response(null, 204));
    await repository(mockFetch).resetPassword(
      testSession(),
      'test-only-new-passphrase',
    );
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
      expect.stringContaining('/auth/v1/user'),
      expect.stringContaining('/auth/v1/token?grant_type=refresh_token'),
      expect.stringContaining('/auth/v1/user'),
      expect.stringContaining('/auth/v1/logout?scope=global'),
    ]);
    expect(mockFetch.mock.calls[0]?.[1]?.method).toBe('GET');
    expect(mockFetch.mock.calls[2]?.[1]?.method).toBe('PUT');
  });

  it('no cambia contraseña con JWT inválido', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ code: 'bad_jwt', msg: 'test-only-invalid' }, 401),
      );
    await expect(
      repository(mockFetch).resetPassword(
        testSession(),
        'test-only-new-passphrase',
      ),
    ).rejects.toMatchObject({ reason: 'invalid_session' });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('no cambia contraseña si el refresh está revocado', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(user))
      .mockResolvedValueOnce(
        response(
          { code: 'refresh_token_not_found', msg: 'test-only-revoked' },
          400,
        ),
      );
    await expect(
      repository(mockFetch).resetPassword(
        testSession(),
        'test-only-new-passphrase',
      ),
    ).rejects.toMatchObject({ reason: 'invalid_session' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('no cambia contraseña cuando el refresh pertenece a otra identidad', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response(user))
      .mockResolvedValueOnce(
        response({
          ...sessionPayload(),
          user: { ...user, id: '00000000-0000-4000-8000-000000000099' },
        }),
      );
    await expect(
      repository(mockFetch).resetPassword(
        testSession(),
        'test-only-new-passphrase',
      ),
    ).rejects.toMatchObject({ reason: 'invalid_session' });
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('revoca con JWT del usuario y clave publicable, sin credencial administrativa', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response(null, 204));
    await repository(mockFetch).revokeSession(testSession().accessToken);
    expect(mockFetch.mock.calls[0]?.[0]).toEqual(
      expect.stringContaining('/auth/v1/logout?scope=local'),
    );
    const headers = new Headers(mockFetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Authorization')).toBe(
      `Bearer ${testSession().accessToken}`,
    );
    expect(headers.get('apikey')).toBe(
      testSupabaseEnvironment.SUPABASE_PUBLISHABLE_KEY,
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('clasifica fallos de transporte como indisponibilidad sin filtrar detalles', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error('test-only-private-connection-detail'));
    const operation = repository(mockFetch).login(credentials);
    await expect(operation).rejects.toMatchObject({ reason: 'unavailable' });
    await expect(operation).rejects.not.toThrow(
      'test-only-private-connection-detail',
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
