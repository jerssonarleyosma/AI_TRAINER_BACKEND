import { Pool } from 'pg';
import type { Environment } from '../schemas/env.schema.js';
import type { Logger } from '../utils/logger.js';

// Comparte solo conexiones técnicas, nunca clientes Supabase con sesión.
export function createSessionPool(
  config: Environment,
  log: Logger,
): Pool | null {
  if (!config.SESSION_DATABASE_URL) return null;
  const url = new URL(config.SESSION_DATABASE_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const isProd = config.NODE_ENV === 'production';
  const pool = new Pool({
    connectionString: config.SESSION_DATABASE_URL,
    max: isProd ? 1 : 5,
    connectionTimeoutMillis: isProd ? 3000 : 8000,
    idleTimeoutMillis: 10000,
    maxLifetimeSeconds: 60,
    allowExitOnIdle: true,
    ssl:
      local && config.NODE_ENV !== 'production'
        ? false
        : {
          rejectUnauthorized: true,
          ...(config.SESSION_DATABASE_CA
            ? { ca: config.SESSION_DATABASE_CA.replace(/\\n/g, '\n') }
            : {}),
        },
    application_name: 'ai-trainer-sessions',
  });
  pool.on('error', () => log.error({ event: 'session_storage_failed' }));
  return pool;
}
