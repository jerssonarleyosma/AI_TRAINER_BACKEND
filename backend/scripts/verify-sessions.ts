import { parseEnvironment } from '../src/config/env.js';
import { createSessionPool } from '../src/config/session-database.js';
import { logger } from '../src/utils/logger.js';
import { databaseDiagnosticCode } from '../src/utils/database-diagnostic.js';
import {
  SessionVerificationError,
  verifySessionDatabase,
} from '../src/repositories/session-verification.js';

let pool: ReturnType<typeof createSessionPool> = null;
let stage = 'configuracion';
try {
  const config = parseEnvironment(process.env);
  if (config.NODE_ENV !== 'production' || !config.SESSION_DATABASE_URL) {
    throw new Error('Se requiere configuración completa de producción.');
  }
  pool = createSessionPool(config, logger);
  if (!pool) throw new Error('Almacén no configurado.');
  stage = 'conexion_tls';
  const client = await pool.connect();
  // Una desconexión durante la consulta no debe generar un error crudo de Node.
  const onClientError = () => {};
  client.on('error', onClientError);
  try {
    await verifySessionDatabase(client, process.argv.includes('--login'));
  } finally {
    client.release(true);
    client.removeListener('error', onClientError);
  }
  console.info(
    JSON.stringify({
      success: true,
      check: 'session_database',
      message:
        'Conexión TLS verificada, cuenta técnica y comprobaciones de permisos correctas. Auth permanece bloqueada.',
    }),
  );
} catch (error: unknown) {
  console.error(
    JSON.stringify({
      success: false,
      check: error instanceof SessionVerificationError ? error.check : stage,
      code:
        error instanceof SessionVerificationError
          ? error.diagnosticCode
          : databaseDiagnosticCode(error),
      message:
        'Verificación fallida. No habilitar Auth. No compartir credenciales.',
    }),
  );
  process.exitCode = 1;
} finally {
  if (pool) {
    try {
      await pool.end();
    } catch {
      process.exitCode = 1;
    }
  }
}
