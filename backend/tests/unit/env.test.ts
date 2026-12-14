import { describe, expect, it } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

function parseTestEnvironment(input: NodeJS.ProcessEnv = {}) {
  return parseEnvironment({ ...testSupabaseEnvironment, ...input });
}

describe('Configuración de entorno', () => {
  it('usa valores locales y exige configuración de Supabase', () => {
    expect(parseTestEnvironment()).toEqual({
      NODE_ENV: 'development',
      AUTH_PRODUCTION_MODE: 'disabled',
      RAG_ENABLED: false,
      EXAMS_ENABLED: false,
      PORT: 3000,
      APP_URL: 'http://localhost:3000',
      ...testSupabaseEnvironment,
    });
    expect(() => parseEnvironment({})).toThrow(
      'Configuración de entorno inválida: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, AUTH_COOKIE_SECRET',
    );
  });

  it('convierte el puerto a número', () => {
    expect(parseTestEnvironment({ PORT: '4000' }).PORT).toBe(4000);
  });

  it('RAG requiere un true explícito y no interpreta false como verdadero', () => {
    expect(parseTestEnvironment({ RAG_ENABLED: 'true' }).RAG_ENABLED).toBe(
      true,
    );
    expect(parseTestEnvironment({ RAG_ENABLED: 'false' }).RAG_ENABLED).toBe(
      false,
    );
    expect(() => parseTestEnvironment({ RAG_ENABLED: 'yes' })).toThrow(
      'RAG_ENABLED',
    );
  });

  it.each(['', '0', '65536', '3.5', 'invalid'])(
    'rechaza el puerto %s',
    (PORT) => {
      expect(() => parseTestEnvironment({ PORT })).toThrow();
    },
  );

  it.each([
    'javascript:alert(1)',
    'https://example.com/path',
    'https://user:secret@example.com',
    'https://example.com?next=other',
    'https://example.com#fragment',
  ])('rechaza orígenes no permitidos', (APP_URL) => {
    expect(() => parseTestEnvironment({ APP_URL })).toThrow();
  });

  it('no expone valores inválidos', () => {
    expect(() => parseTestEnvironment({ APP_URL: 'secret-value' })).toThrow(
      'Configuración de entorno inválida: APP_URL',
    );
  });

  it('rechaza entornos desconocidos', () => {
    expect(() => parseTestEnvironment({ NODE_ENV: 'unknown' })).toThrow();
  });

  it('rechaza modos de Auth desconocidos en lugar de habilitar por coerción', () => {
    expect(() =>
      parseTestEnvironment({ AUTH_PRODUCTION_MODE: 'true' }),
    ).toThrow('AUTH_PRODUCTION_MODE');
  });

  it.each(['', 'short', 'x'.repeat(64), '0'.repeat(63)])(
    'exige una clave de firma hexadecimal de 32 bytes',
    (AUTH_COOKIE_SECRET) => {
      expect(() => parseTestEnvironment({ AUTH_COOKIE_SECRET })).toThrow(
        'Configuración de entorno inválida: AUTH_COOKIE_SECRET',
      );
    },
  );

  it('exige un origen HTTPS explícito en producción', () => {
    expect(() => parseTestEnvironment({ NODE_ENV: 'production' })).toThrow();
    expect(() =>
      parseTestEnvironment({
        NODE_ENV: 'production',
        APP_URL: 'http://example.com',
      }),
    ).toThrow();
    expect(
      parseTestEnvironment({
        NODE_ENV: 'production',
        APP_URL: 'https://example.com',
      }).APP_URL,
    ).toBe('https://example.com');
  });

  it.each([
    '',
    'sb_secret_test',
    'eyJlegacy.jwt.key',
    'sb_publishable_',
    ' sb_publishable_test',
  ])(
    'rechaza claves vacías, administrativas o legacy',
    (SUPABASE_PUBLISHABLE_KEY) => {
      expect(() => parseTestEnvironment({ SUPABASE_PUBLISHABLE_KEY })).toThrow(
        'Configuración de entorno inválida: SUPABASE_PUBLISHABLE_KEY',
      );
    },
  );

  it.each([
    '',
    'not-a-url',
    'http://remote.example.test',
    'https://user:password@supabase.example.test',
    'https://supabase.example.test/rest/v1',
    'https://supabase.example.test?token=secret',
    'https://supabase.example.test#fragment',
  ])('rechaza URLs Supabase inseguras o con rutas', (SUPABASE_URL) => {
    expect(() => parseTestEnvironment({ SUPABASE_URL })).toThrow(
      'Configuración de entorno inválida: SUPABASE_URL',
    );
  });

  it.each([
    'http://localhost:54321',
    'http://127.0.0.1:54321',
    'http://[::1]:54321',
  ])(
    'permite Supabase local por HTTP solo fuera de producción',
    (SUPABASE_URL) => {
      expect(parseTestEnvironment({ SUPABASE_URL }).SUPABASE_URL).toBe(
        SUPABASE_URL,
      );
      expect(() =>
        parseTestEnvironment({
          NODE_ENV: 'production',
          APP_URL: 'https://example.com',
          SUPABASE_URL,
        }),
      ).toThrow('SUPABASE_URL debe usar HTTPS en producción.');
    },
  );
});
