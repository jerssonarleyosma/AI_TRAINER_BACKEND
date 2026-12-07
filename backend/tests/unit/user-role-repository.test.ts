import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { SupabaseUserRoleRepository } from '../../src/repositories/user-role.repository.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Repositorio de roles del usuario', () => {
  it('lee roles usando el JWT validado y filtra por UUID del usuario', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(response([{ roles: { name: 'formador' } }]));
    const repository = new SupabaseUserRoleRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(
      repository.getForUser(
        '00000000-0000-4000-8000-000000000002',
        'verified-user-token',
      ),
    ).resolves.toEqual(['formador']);

    const [url, options] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(
      expect.stringContaining(
        '/rest/v1/user_roles?select=roles%28name%29&user_id=eq.',
      ),
    );
    expect(new Headers(options?.headers).get('Authorization')).toBe(
      'Bearer verified-user-token',
    );
  });

  it('falla de forma cerrada si no puede consultar las asignaciones', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(response({ message: 'private database detail' }, 500));
    const repository = new SupabaseUserRoleRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(
      repository.getForUser(
        '00000000-0000-4000-8000-000000000002',
        'verified-user-token',
      ),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'USER_ROLES_UNAVAILABLE',
    });
  });
});
