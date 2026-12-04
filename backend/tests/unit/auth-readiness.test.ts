import { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PostgresAuthReadiness } from '../../src/services/auth-readiness.service.js';

afterEach(() => vi.restoreAllMocks());

describe('diagnóstico privado de disponibilidad Auth', () => {
  it('registra únicamente etapa y código cuando falta la conexión', async () => {
    const log = { info: vi.fn(), error: vi.fn() };
    const readiness = new PostgresAuthReadiness(null, log);
    await expect(readiness.check()).rejects.toMatchObject({
      statusCode: 503,
      code: 'AUTH_NOT_READY',
    });
    expect(log.error).toHaveBeenCalledExactlyOnceWith({
      event: 'auth_readiness_failed',
      check: 'configuracion_sesiones',
      code: 'UNCLASSIFIED',
    });
  });

  it.each(['28P01', 'SELF_SIGNED_CERT_IN_CHAIN', 'codigo-con-secreto'])(
    'no expone el error de conexión %s al cliente ni al log',
    async (code) => {
      const pool = new Pool();
      vi.spyOn(pool, 'connect').mockRejectedValue(
        Object.assign(new Error('postgresql://usuario:secreto@host'), {
          code,
          detail: 'datos privados',
        }),
      );
      const log = { info: vi.fn(), error: vi.fn() };
      const readiness = new PostgresAuthReadiness(pool, log);
      try {
        await expect(readiness.check()).rejects.toMatchObject({
          statusCode: 503,
          code: 'AUTH_NOT_READY',
        });
        expect(log.error).toHaveBeenCalledExactlyOnceWith({
          event: 'auth_readiness_failed',
          check: 'conexion_tls',
          code: code === 'codigo-con-secreto' ? 'UNCLASSIFIED' : code,
        });
        expect(JSON.stringify(log.error.mock.calls)).not.toMatch(
          /secreto|privados|postgresql/,
        );
      } finally {
        await pool.end();
      }
    },
  );
});
