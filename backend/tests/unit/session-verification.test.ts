import { describe, expect, it, vi } from 'vitest';
import {
  SessionVerificationError,
  verifySessionDatabase,
} from '../../src/repositories/session-verification.js';

function clientWith(failedCheck?: number) {
  let checks = 0;
  return {
    query: vi.fn((sql: string) => {
      if (sql.includes(' as safe')) {
        checks += 1;
        return Promise.resolve({ rows: [{ safe: checks !== failedCheck }] });
      }
      if (sql.includes(' as active'))
        return Promise.resolve({ rows: [{ active: false }] });
      return Promise.resolve({ rows: [] });
    }),
  };
}

describe('verificación privada de sesiones', () => {
  it('usa una transacción read only y no recupera filas de sesiones', async () => {
    const client = clientWith();
    await verifySessionDatabase(client);
    const queries = client.query.mock.calls.map(([sql]) => sql);
    expect(queries[0]).toBe('begin read only');
    expect(queries.at(-1)).toBe('rollback');
    expect(queries.some((sql) => sql.includes('limit 0'))).toBe(true);
    expect(queries.join('\n')).not.toMatch(
      /\b(insert into|update|delete from|alter|create)\s/i,
    );
  });

  it.each([
    { index: 1, check: 'cuenta_tecnica' },
    { index: 2, check: 'tabla_permisos_rls' },
    { index: 3, check: 'funcion_privada' },
  ])('rechaza $check insegura', async ({ index, check }) => {
    const client = clientWith(index);
    await expect(verifySessionDatabase(client)).rejects.toMatchObject({
      check,
      diagnosticCode: 'CHECK_FAILED',
    });
    expect(client.query).toHaveBeenLastCalledWith('rollback');
  });

  it('no propaga mensajes del driver que pueden contener secretos', async () => {
    const client = {
      query: vi.fn().mockRejectedValue(new Error('postgresql://secreto')),
    };
    await expect(verifySessionDatabase(client)).rejects.toBeInstanceOf(
      SessionVerificationError,
    );
    await expect(verifySessionDatabase(client)).rejects.not.toThrow('secreto');
  });

  it('conserva solo el código conocido de SQL, no los detalles ni la causa', async () => {
    const client = clientWith();
    client.query.mockRejectedValueOnce(
      Object.assign(new Error('postgresql://usuario:secreto@host'), {
        code: '42501',
        detail: 'datos privados',
      }),
    );
    let caught: unknown;
    try {
      await verifySessionDatabase(client);
    } catch (error: unknown) {
      caught = error;
    }
    expect(caught).toMatchObject({
      check: 'transaccion',
      diagnosticCode: '42501',
    });
    expect(JSON.stringify(caught)).not.toMatch(/secreto|privados/);
    expect(caught).not.toHaveProperty('cause');
  });
});
