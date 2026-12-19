import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Environment } from '../schemas/env.schema.js';
import type { SessionService } from '../services/session.service.js';
import type { ExamService } from '../services/exam.service.js';
import type { LoginRateLimiter } from '../repositories/login-rate-limit.repository.js';
import { authenticate } from '../middlewares/authenticate.js';
import { requireCohortDocumentAccess } from '../middlewares/cohort-access.middleware.js';
import { requireCsrf } from '../middlewares/csrf.js';
import { validate } from '../middlewares/validate.js';
import { AuthCookies } from '../utils/auth-cookies.js';
import { AppError } from '../errors/app-error.js';
import type { AuthContext } from '../types/session.js';
import {
  examSaveSchema,
  examReviewSchema,
  examQuestionSchema,
  examCheckpointConfigSchema,
} from '../schemas/exam.schema.js';

export function createExamRouter(
  config: Environment,
  sessions: SessionService,
  service: ExamService,
  suggestionLimiter: LoginRateLimiter,
): Router {
  const router = Router();
  const csrf = requireCsrf(config.APP_URL, new AuthCookies(config));
  const id = z.object({ id: z.uuid() }).strict();
  router.use(
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!config.EXAMS_ENABLED)
        throw new AppError(
          503,
          'EXAMS_NOT_READY',
          'Los exámenes no están habilitados.',
        );
      next();
    },
    express.json({ limit: '32kb', inflate: false }),
    authenticate(sessions, new AuthCookies(config)),
  );

  type Action = (
    req: Parameters<RequestHandler>[0],
    auth: AuthContext,
  ) => Promise<unknown>;
  const param = (req: Parameters<RequestHandler>[0], key = 'id') =>
    z.uuid().parse(req.params[key]);
  const handle =
    (action: Action): RequestHandler =>
    async (req, res) => {
      const auth = res.locals['auth'] as AuthContext;
      const data = await action(req, auth);
      res.json({
        success: true,
        data,
        message: 'Operación de examen completada',
      });
    };
  router.get(
    '/documents/:id/preview',
    validate(id, 'params'),
    handle((req, auth) => service.preview(param(req), auth.accessToken)),
  );
  router.get(
    '/documents/:id/checkpoints',
    validate(id, 'params'),
    handle((req, auth) =>
      service.checkpointConfiguration(param(req), auth.accessToken),
    ),
  );
  router.put(
    '/lessons/:id/checkpoint',
    csrf,
    validate(id, 'params'),
    validate(examCheckpointConfigSchema),
    handle((req, auth) =>
      service.configureCheckpoint(
        param(req),
        req.body as unknown,
        auth.accessToken,
      ),
    ),
  );
  router.get(
    '/attempts',
    validate(
      z
        .object({
          before: z.coerce.number().int().positive().safe().optional(),
        })
        .strict(),
      'query',
    ),
    handle((req, auth) =>
      service.list(
        req.query['before'] === undefined
          ? undefined
          : Number(req.query['before']),
        auth.accessToken,
      ),
    ),
  );
  router.post(
    '/documents/:id/start',
    csrf,
    validate(id, 'params'),
    requireCohortDocumentAccess(config),
    validate(
      z
        .object({
          completedLessons: z.number().int().nonnegative().optional(),
          totalLessons: z.number().int().positive().optional(),
        })
        .strict(),
    ),
    handle((req, auth) =>
      service.start(
        param(req),
        auth.accessToken,
        req.body as {
          completedLessons?: number;
          totalLessons?: number;
        },
      ),
    ),
  );
  router.get(
    '/attempts/:id',
    validate(id, 'params'),
    handle((req, auth) => service.get(param(req), auth.accessToken)),
  );
  router.patch(
    '/attempts/:id/questions/:questionId',
    csrf,
    validate(
      z.object({ id: z.uuid(), questionId: z.uuid() }).strict(),
      'params',
    ),
    validate(examSaveSchema),
    handle((req, auth) =>
      service.save(
        param(req),
        param(req, 'questionId'),
        req.body as unknown,
        auth.accessToken,
      ),
    ),
  );
  router.post(
    '/attempts/:id/submit',
    csrf,
    validate(id, 'params'),
    validate(z.object({}).strict()),
    handle((req, auth) => service.submit(param(req), auth.accessToken)),
  );
  router.put(
    '/questions/:id',
    csrf,
    validate(id, 'params'),
    validate(examQuestionSchema),
    handle((req, auth) =>
      service.configure(param(req), req.body as unknown, auth.accessToken),
    ),
  );
  router.post(
    '/submissions/:id/review',
    csrf,
    validate(id, 'params'),
    validate(examReviewSchema),
    handle((req, auth) =>
      service.review(param(req), req.body as unknown, auth.accessToken),
    ),
  );
  router.post(
    '/submissions/:id/ai-suggestion',
    csrf,
    validate(id, 'params'),
    validate(z.object({}).strict()),
    async (_req, res, next) => {
      const auth = res.locals['auth'] as AuthContext;
      let quota;
      try {
        quota = await suggestionLimiter.consume(auth.user.id);
      } catch {
        throw new AppError(
          503,
          'EXAMS_UNAVAILABLE',
          'Evaluación de IA no disponible.',
        );
      }
      if (!quota.allowed) {
        res.setHeader('Retry-After', quota.retryAfter);
        throw new AppError(
          429,
          'EXAM_AI_RATE_LIMITED',
          'Demasiadas solicitudes de evaluación.',
        );
      }
      next();
    },
    handle((req, auth) => service.suggest(param(req), auth.accessToken)),
  );
  return router;
}
