import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { SupabaseAdminDashboardRepository } from '../../src/repositories/admin-dashboard.repository.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Repositorio del resumen administrativo', () => {
  it('consulta el conteo de usuarios con el token autenticado', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(response(35));
    const repository = new SupabaseAdminDashboardRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(repository.countUsers('verified-user-token')).resolves.toBe(
      35,
    );

    const [url, options] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(
      expect.stringContaining('/rest/v1/rpc/admin_user_count'),
    );
    expect(new Headers(options?.headers).get('Authorization')).toBe(
      'Bearer verified-user-token',
    );
  });

  it('falla de forma explícita ante un conteo inválido o error de base de datos', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(response({ message: 'private database detail' }, 500));
    const repository = new SupabaseAdminDashboardRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(
      repository.countUsers('verified-user-token'),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'ADMIN_DASHBOARD_UNAVAILABLE',
    });
  });
});
