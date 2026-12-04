import { parseEnvironment } from './config/env.js';
import { logger } from './utils/logger.js';

try {
  const env = parseEnvironment(process.env);
  const { default: app } = await import('./app.js');
  const server = app.listen(env.PORT, '127.0.0.1', () => {
    logger.info({ event: 'server_started', port: env.PORT });
  });
  server.on('error', () => {
    logger.error({ event: 'startup_failed' });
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
} catch {
  logger.error({ event: 'startup_failed' });
  process.exitCode = 1;
}
