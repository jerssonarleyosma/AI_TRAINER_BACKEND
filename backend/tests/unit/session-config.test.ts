import { describe, expect, it, vi } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { createSessionPool } from '../../src/config/session-database.js';
import {
  testSessionEnvironment,
  testSupabaseEnvironment,
} from '../fixtures/env.js';

describe('Configuración de sesiones', () => {
  it('permite health sin conexión técnica, sin crear un pool', () => {
    expect(
      createSessionPool(parseEnvironment(testSupabaseEnvironment), {
        info: vi.fn(),
        error: vi.fn(),
      }),
    ).toBeNull();
  });

  it.each([
    { SESSION_DATABASE_URL: testSessionEnvironment.SESSION_DATABASE_URL },
    { SESSION_ENCRYPTION_KEY: testSessionEnvironment.SESSION_ENCRYPTION_KEY },
    { ...testSessionEnvironment, SESSION_ENCRYPTION_KEY: 'short' },
    {
      ...testSessionEnvironment,
      SESSION_DATABASE_URL: 'postgresql://postgres:private@host.test/postgres',
    },
    {
      ...testSessionEnvironment,
      SESSION_DATABASE_URL: `${testSessionEnvironment.SESSION_DATABASE_URL}?sslmode=disable`,
    },
    { SESSION_DATABASE_CA: '-----BEGIN CERTIFICATE-----test-only' },
  ])(
    'rechaza configuraciones incompletas o privilegiadas sin revelar secretos',
    (input) => {
      expect(() =>
        parseEnvironment({ ...testSupabaseEnvironment, ...input }),
      ).toThrow('Configuración de entorno inválida:');
      expect(() =>
        parseEnvironment({ ...testSupabaseEnvironment, ...input }),
      ).not.toThrow('private@host');
    },
  );

  it('limita el pool y verifica certificados TLS sin conectarse', async () => {
    const pool = createSessionPool(
      parseEnvironment({
        ...testSupabaseEnvironment,
        ...testSessionEnvironment,
        NODE_ENV: 'production',
        APP_URL: 'https://app.example.test',
      }),
      { info: vi.fn(), error: vi.fn() },
    );
    expect(pool?.options.max).toBe(1);
    expect(pool?.options.connectionTimeoutMillis).toBe(3000);
    expect(pool?.options.ssl).toMatchObject({ rejectUnauthorized: true });
    expect(pool?.totalCount).toBe(0);
    await pool?.end();
  });
});
