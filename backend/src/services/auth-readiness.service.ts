import type { Pool } from 'pg';
import { AppError } from '../errors/app-error.js';
import {
  SessionVerificationError,
  verifySessionDatabase,
} from '../repositories/session-verification.js';
import type { Logger } from '../utils/logger.js';
import {
  databaseDiagnosticCode,
  type AuthReadinessStage,
} from '../utils/database-diagnostic.js';

export interface AuthReadiness {
  check(): Promise<void>;
}

export class PostgresAuthReadiness implements AuthReadiness {
  private pending: Promise<void> | undefined;
  private checkedAt = 0;

  constructor(
    private readonly pool: Pool | null,
    private readonly log: Logger,
  ) {}

  check(): Promise<void> {
    // Solo memoiza la inspección de configuración, nunca sesiones o límites.
    if (!this.pending || Date.now() - this.checkedAt > 60000) {
      this.checkedAt = Date.now();
      this.pending = this.inspect();
    }
    return this.pending;
  }

  private async inspect(): Promise<void> {
    let stage: AuthReadinessStage = 'configuracion_sesiones';
    try {
      if (!this.pool) throw new Error('Almacén ausente.');
      stage = 'conexion_tls';
      const client = await this.pool.connect();
      const onError = () => {};
      client.on('error', onError);
      try {
        await verifySessionDatabase(client, true);
      } finally {
        client.release(true);
        client.removeListener('error', onError);
      }
      this.log.info({ event: 'auth_readiness_passed' });
    } catch (error: unknown) {
      this.log.error({
        event: 'auth_readiness_failed',
        check: error instanceof SessionVerificationError ? error.check : stage,
        code:
          error instanceof SessionVerificationError
            ? error.diagnosticCode
            : databaseDiagnosticCode(error),
      });
      throw new AppError(
        503,
        'AUTH_NOT_READY',
        'Autenticación no habilitada en este entorno',
      );
    }
  }
}
