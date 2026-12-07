import express from 'express';
import { securityHeaders } from './middlewares/security-headers.js';
import { parseEnvironment } from './config/env.js';
import { createErrorHandler } from './middlewares/error-handler.js';
import { notFound } from './middlewares/not-found.js';
import { apiRouter } from './routes/index.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createTrainingRouter } from './routes/training.routes.js';
import { SupabaseAuthRepository } from './repositories/auth.repository.js';
import { SupabaseTrainingRepository } from './repositories/training.repository.js';
import { AuthService } from './services/auth.service.js';
import { OpenAiTrainingAiService } from './services/openai-training-ai.service.js';
import { TrainingIngestionService } from './services/training-ingestion.service.js';
import type { AuthGateway } from './types/auth.js';
import { logger, type Logger } from './utils/logger.js';
import { createSessionPool } from './config/session-database.js';
import { PostgresSessionRepository } from './repositories/session.repository.js';
import { SessionService } from './services/session.service.js';
import { SessionCrypto } from './utils/session-crypto.js';
import type { SessionGateway, SessionStore } from './types/session.js';
import {
  PostgresAuthReadiness,
  type AuthReadiness,
} from './services/auth-readiness.service.js';
import {
  PostgresLoginRateLimiter,
  type LoginRateLimiter,
} from './repositories/login-rate-limit.repository.js';
import { SupabaseUserRoleRepository } from './repositories/user-role.repository.js';
import type { UserRoleReader } from './types/roles.js';

export function createApp(
  log: Logger = logger,
  dependencies: {
    authGateway?: AuthGateway;
    sessionGateway?: SessionGateway;
    sessionStore?: SessionStore;
    authReadiness?: AuthReadiness;
    loginRateLimiter?: LoginRateLimiter;
    userRoleReader?: UserRoleReader;
    trainingService?: TrainingIngestionService;
  } = {},
) {
  const config = parseEnvironment(process.env);
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders());
  const provider = new SupabaseAuthRepository(config);
  const gateway = dependencies.authGateway ?? provider;
  const auth = new AuthService(gateway, config.APP_URL);
  const pool = dependencies.sessionStore
    ? null
    : createSessionPool(config, log);
  const store =
    dependencies.sessionStore ?? new PostgresSessionRepository(pool);
  const sessions = new SessionService(
    auth,
    dependencies.sessionGateway ?? provider,
    store,
    config.SESSION_ENCRYPTION_KEY
      ? new SessionCrypto(config.SESSION_ENCRYPTION_KEY)
      : null,
  );
  const userRoleReader =
    dependencies.userRoleReader ?? new SupabaseUserRoleRepository(config);
  const trainingService =
    dependencies.trainingService ??
    new TrainingIngestionService(
      new SupabaseTrainingRepository(config),
      new OpenAiTrainingAiService(config),
    );
  app.use(
    '/api/training',
    createTrainingRouter(config, sessions, userRoleReader, trainingService),
  );
  app.use(express.json({ limit: '16kb', inflate: false }));
  app.use(
    '/api/auth',
    createAuthRouter(
      config,
      auth,
      sessions,
      {
        readiness:
          dependencies.authReadiness ?? new PostgresAuthReadiness(pool, log),
        limiter:
          dependencies.loginRateLimiter ??
          new PostgresLoginRateLimiter(pool, config.AUTH_COOKIE_SECRET),
      },
      userRoleReader,
    ),
  );
  app.use('/api', apiRouter);
  app.use(notFound);
  app.use(createErrorHandler(log));
  return app;
}

export default createApp();
