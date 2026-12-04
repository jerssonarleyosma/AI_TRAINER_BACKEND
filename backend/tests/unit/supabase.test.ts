import { describe, expect, it, vi } from 'vitest';
import {
  createPublicSupabaseClient,
  createUserDataClient,
} from '../../src/config/supabase.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

function createMockFetch() {
  return vi.fn<typeof fetch>().mockImplementation(() =>
    Promise.resolve(
      new Response('[]', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  );
}

describe('Fábricas Supabase', () => {
  it('crear un cliente no inicia solicitudes ni sesiones', async () => {
    const mockFetch = createMockFetch();
    const client = createPublicSupabaseClient(
      testSupabaseEnvironment,
      mockFetch,
    );
    expect((await client.auth.getSession()).data.session).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(client.storage).toBeDefined();
  });

  it('el cliente público usa únicamente la clave publicable', async () => {
    const mockFetch = createMockFetch();
    const client = createPublicSupabaseClient(
      testSupabaseEnvironment,
      mockFetch,
    );
    const result = await client.from('test_only_resource').select('*');
    expect(result.error).toBeNull();
    const [url, options] = mockFetch.mock.calls[0]!;
    const headers = new Headers(options?.headers);
    const requestedUrl =
      typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
    expect(requestedUrl).toContain('/rest/v1/test_only_resource');
    expect(headers.get('apikey')).toBe(
      testSupabaseEnvironment.SUPABASE_PUBLISHABLE_KEY,
    );
    expect(headers.get('authorization')).not.toBe('Bearer test-only-user-a');
  });

  it('mantiene contextos independientes para solicitudes concurrentes', async () => {
    const mockFetch = createMockFetch();
    const first = createUserDataClient(
      testSupabaseEnvironment,
      'test-only-user-a',
      mockFetch,
    );
    const second = createUserDataClient(
      testSupabaseEnvironment,
      'test-only-user-b',
      mockFetch,
    );
    await Promise.all([
      first.from('test_only_resource').select('*'),
      second.from('test_only_resource').select('*'),
    ]);
    const headers = mockFetch.mock.calls.map(
      ([, options]) => new Headers(options?.headers),
    );
    expect(headers.map((value) => value.get('authorization')).sort()).toEqual([
      'Bearer test-only-user-a',
      'Bearer test-only-user-b',
    ]);
    expect(
      headers.every(
        (value) =>
          value.get('apikey') ===
          testSupabaseEnvironment.SUPABASE_PUBLISHABLE_KEY,
      ),
    ).toBe(true);
    expect(first).not.toBe(second);
  });

  it('el cliente de datos no permite manipular sesiones Auth', () => {
    const client = createUserDataClient(
      testSupabaseEnvironment,
      'test-only-user-a',
      createMockFetch(),
    );
    expect(() => client.auth.getSession()).toThrow('accessToken');
  });

  it('rechaza un contexto de usuario vacío sin hacer solicitudes', () => {
    const mockFetch = createMockFetch();
    expect(() =>
      createUserDataClient(testSupabaseEnvironment, ' ', mockFetch),
    ).toThrow();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('propaga denegaciones del proveedor sin omitir políticas', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ code: '42501', message: 'test-only-denied' }),
        {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );
    const client = createUserDataClient(
      testSupabaseEnvironment,
      'test-only-invalid-token',
      mockFetch,
    );
    const result = await client.from('test_only_resource').select('*');
    expect(result.status).toBe(403);
    expect(result.error?.code).toBe('42501');
    expect(result.data).toBeNull();
  });
});
