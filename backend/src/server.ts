import { parseEnvironment } from './config/env.js';
import { logger } from './utils/logger.js';

function startupFailure(error: unknown) {
  if (error instanceof Error) {
    const match = /^Configuración de entorno inválida: ([A-Z0-9_,. ]+)$/.exec(
      error.message,
    );
    if (match?.[1]) {
      return {
        reason: 'configuration_invalid' as const,
        configurationFields: match[1]
          .split(', ')
          .filter((field) => /^[A-Z][A-Z0-9_]*$/.test(field)),
      };
    }
    if (
      error.message.startsWith('APP_URL ') ||
      error.message.startsWith('SUPABASE_URL ')
    ) {
      return { reason: 'configuration_invalid' as const };
    }
  }
  return { reason: 'initialization_failed' as const };
}

try {
  const env = parseEnvironment(process.env);
  const { default: app } = await import('./app.js');
  const server = app.listen(env.PORT, '127.0.0.1', () => {
    logger.info({ event: 'server_started', port: env.PORT });
  });
  server.on('error', (error: NodeJS.ErrnoException) => {
    logger.error({
      event: 'startup_failed',
      reason: error.code === 'EADDRINUSE' ? 'port_in_use' : 'listen_failed',
    });
    process.exitCode = 1;
  });
  const shutdown = () => {
    server.close(() => {
      logger.info({ event: 'server_closed' });
    });
    setTimeout(() => server.closeAllConnections(), 5000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  process.on('uncaughtException', (error) => {
    logger.error({
      event: 'uncaught_exception',
      message: error.message,
      ...(error.stack ? { stack: error.stack } : {}),
    });
  });
  process.on('unhandledRejection', (reason) => {
    logger.error({
      event: 'unhandled_rejection',
      message: reason instanceof Error ? reason.message : String(reason),
      ...(reason instanceof Error && reason.stack ? { stack: reason.stack } : {}),
    });
  });
} catch (error: unknown) {
  logger.error({ event: 'startup_failed', ...startupFailure(error) });
  process.exitCode = 1;
}
