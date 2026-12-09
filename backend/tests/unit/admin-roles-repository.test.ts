import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { SupabaseAdminRolesRepository } from '../../src/repositories/admin-roles.repository.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Repositorio del directorio administrativo', () => {
  it('devuelve los conteos de los tres roles en orden fijo', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response([
        { role_name: 'admin', user_count: 2 },
        { role_name: 'formador', user_count: 1 },
        { role_name: 'asesor', user_count: 0 },
      ]),
    );
    const repository = new SupabaseAdminRolesRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(
      repository.getRoleCounts('verified-user-token'),
    ).resolves.toEqual([
      { role: 'admin', userCount: 2 },
      { role: 'formador', userCount: 1 },
      { role: 'asesor', userCount: 0 },
    ]);

    const [url, options] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(
      expect.stringContaining('/rest/v1/rpc/admin_role_user_counts'),
    );
    expect(new Headers(options?.headers).get('Authorization')).toBe(
      'Bearer verified-user-token',
    );
  });

  it('lee solo los campos de perfil necesarios y omite avatares sin HTTPS', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      response([
        {
          user_id: '086ad538-5ebc-4423-9fb7-abd633dba77d',
          first_name: 'JERSSON',
          last_name: 'OSMA',
          avatar_url: 'https://example.com/avatar.png',
        },
        {
          user_id: '814bf1bc-23b4-4d84-a80c-f7c77b37a7d2',
          first_name: 'JUAN',
          last_name: 'GONZALEZ',
          avatar_url: 'http://example.com/avatar.png',
        },
      ]),
    );
    const repository = new SupabaseAdminRolesRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(
      repository.getUsersForRole('formador', 'verified-user-token'),
    ).resolves.toEqual([
      {
        id: '086ad538-5ebc-4423-9fb7-abd633dba77d',
        firstName: 'JERSSON',
        lastName: 'OSMA',
        avatarUrl: 'https://example.com/avatar.png',
      },
      {
        id: '814bf1bc-23b4-4d84-a80c-f7c77b37a7d2',
        firstName: 'JUAN',
        lastName: 'GONZALEZ',
        avatarUrl: null,
      },
    ]);

    const [url, options] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(
      expect.stringContaining('/rest/v1/rpc/admin_role_users'),
    );
    expect(options?.body).toBe('{"target_role":"formador"}');
  });

  it('falla de forma explícita cuando la consulta del directorio no está disponible', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(response({ message: 'private database detail' }, 500));
    const repository = new SupabaseAdminRolesRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );

    await expect(
      repository.getRoleCounts('verified-user-token'),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: 'ADMIN_DIRECTORY_UNAVAILABLE',
    });
  });
});
