import express from 'express';
import { securityHeaders } from './middlewares/security-headers.js';
import { parseEnvironment } from './config/env.js';
import { createErrorHandler } from './middlewares/error-handler.js';
import { notFound } from './middlewares/not-found.js';
import { apiRouter } from './routes/index.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { createCampaignsRouter } from './routes/campaigns.routes.js';
import { createCohortsRouter } from './routes/cohorts.routes.js';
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
import { createAdminRouter } from './routes/admin.routes.js';
import { SupabaseAdminDashboardRepository } from './repositories/admin-dashboard.repository.js';
import { AdminDashboardService } from './services/admin-dashboard.service.js';
import type { AdminDashboardSummaryReader } from './types/admin-summary.js';
import { SupabaseAdminRolesRepository } from './repositories/admin-roles.repository.js';
import type { AdminRoleDirectoryReader } from './types/admin-directory.js';
import { SupabaseTrainingRagRepository } from './repositories/training-rag.repository.js';
import { TrainingRagService } from './services/training-rag.service.js';
import type { RagResponder } from './types/rag.js';
import { SupabaseExamRepository } from './repositories/exam.repository.js';
import { ExamService } from './services/exam.service.js';
import { createExamRouter } from './routes/exam.routes.js';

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
    adminDashboard?: AdminDashboardSummaryReader;
    adminRoleDirectory?: AdminRoleDirectoryReader;
    ragService?: RagResponder;
    ragRateLimiter?: LoginRateLimiter;
    examService?: ExamService;
    examSuggestionLimiter?: LoginRateLimiter;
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
      new SupabaseTrainingRepository(config, globalThis.fetch, log),
      new OpenAiTrainingAiService(config, globalThis.fetch, log),
      config.EXAMS_ENABLED,
    );
  const adminDashboard =
    dependencies.adminDashboard ??
    new AdminDashboardService(
      new SupabaseAdminDashboardRepository(config),
      trainingService,
      store,
    );
  const adminRoleDirectory =
    dependencies.adminRoleDirectory ?? new SupabaseAdminRolesRepository(config);
  const examService =
    dependencies.examService ??
    new ExamService(
      new SupabaseExamRepository(config),
      new OpenAiTrainingAiService(config, globalThis.fetch, log),
    );
  app.use(
    '/api/training/exams',
    createExamRouter(
      config,
      sessions,
      examService,
      dependencies.examSuggestionLimiter ??
        new PostgresLoginRateLimiter(
          pool,
          config.AUTH_COOKIE_SECRET,
          'exam_review',
        ),
    ),
  );
  app.use(
    '/api/admin',
    createAdminRouter(
      config,
      sessions,
      userRoleReader,
      adminDashboard,
      adminRoleDirectory,
    ),
  );
  app.use(
    '/api/campaigns',
    createCampaignsRouter(config, sessions, userRoleReader),
  );
  app.use(
    '/api/cohorts',
    createCohortsRouter(config, sessions, userRoleReader),
  );
  app.use(
    '/api/training',
    createTrainingRouter(config, sessions, userRoleReader, trainingService, {
      service:
        dependencies.ragService ??
        new TrainingRagService(
          new SupabaseTrainingRagRepository(config),
          new OpenAiTrainingAiService(config, globalThis.fetch, log),
          userRoleReader,
          config.EXAMS_ENABLED
            ? (token) => examService.assertChatAllowed(token)
            : undefined,
        ),
      limiter:
        dependencies.ragRateLimiter ??
        new PostgresLoginRateLimiter(pool, config.AUTH_COOKIE_SECRET, 'rag'),
    }),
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
