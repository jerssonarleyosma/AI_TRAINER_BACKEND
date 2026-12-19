import express, { Router } from 'express';
import { TrainingController } from '../controllers/training.controller.js';
import { AuthCookies } from '../utils/auth-cookies.js';
import { authenticate } from '../middlewares/authenticate.js';
import { requireCsrf } from '../middlewares/csrf.js';
import { requireRole } from '../middlewares/require-role.middleware.js';
import { validate } from '../middlewares/validate.js';
import type { Environment } from '../schemas/env.schema.js';
import {
  createUploadSchema,
  emptyObjectSchema,
  lessonUpdateSchema,
  quizUpdateSchema,
  quizSubmissionSchema,
  trainingAssignmentSchema,
  updateAudienceSchema,
} from '../schemas/training.schema.js';
import type { SessionService } from '../services/session.service.js';
import type { TrainingIngestionService } from '../services/training-ingestion.service.js';
import type { UserRoleReader } from '../types/roles.js';
import type { RagResponder } from '../types/rag.js';
import type { LoginRateLimiter } from '../repositories/login-rate-limit.repository.js';
import { TrainingRagController } from '../controllers/training-rag.controller.js';
import {
  ragDocumentParamsSchema,
  ragQuestionSchema,
} from '../schemas/rag.schema.js';
import { limitRagQuestions } from '../middlewares/rag-rate-limit.js';
import { AppError } from '../errors/app-error.js';
import { requireCohortDocumentAccess } from '../middlewares/cohort-access.middleware.js';

const managers = ['admin', 'formador'] as const;
const allTrainingRoles = ['admin', 'formador', 'asesor', 'staff'] as const;

export function createTrainingRouter(
  config: Environment,
  sessions: SessionService,
  userRoles: UserRoleReader,
  service: TrainingIngestionService,
  rag?: { service: RagResponder; limiter: LoginRateLimiter },
): Router {
  const router = Router();
  const cookies = new AuthCookies(config);
  const csrf = requireCsrf(config.APP_URL, cookies);
  const controller = new TrainingController(service);

  router.use(
    (_request, response, next) => {
      response.setHeader('Cache-Control', 'private, no-store');
      response.setHeader('Pragma', 'no-cache');
      next();
    },
    express.json({ limit: '64kb', inflate: false }),
    authenticate(sessions, cookies),
  );

  router.post(
    '/documents/:id/questions',
    (_request, _response, next) => {
      if (!config.RAG_ENABLED || !rag) {
        throw new AppError(503, 'RAG_NOT_READY', 'RAG no habilitado.');
      }
      next();
    },
    csrf,
    validate(ragDocumentParamsSchema, 'params'),
    validate(ragQuestionSchema),
    ...(rag
      ? [
          limitRagQuestions(rag.limiter),
          new TrainingRagController(rag.service).ask,
        ]
      : []),
  );

  router.get(
    '/documents',
    requireRole(userRoles, allTrainingRoles),
    controller.listDocuments,
  );
  router.get(
    '/formador/dashboard',
    requireRole(userRoles, ['formador']),
    controller.formadorDashboardSummary,
  );
  router.get(
    '/asesor/dashboard',
    requireRole(userRoles, ['asesor']),
    controller.asesorDashboardSummary,
  );
  router.get(
    '/formador/assignments',
    requireRole(userRoles, ['formador']),
    controller.assignmentDirectory,
  );
  router.post(
    '/formador/assignments',
    csrf,
    requireRole(userRoles, ['formador']),
    validate(trainingAssignmentSchema),
    controller.grantDocumentAccess,
  );
  router.post(
    '/formador/assignments/revoke',
    csrf,
    requireRole(userRoles, ['formador']),
    validate(trainingAssignmentSchema),
    controller.revokeDocumentAccess,
  );
  router.post(
    '/documents/upload-url',
    csrf,
    requireRole(userRoles, managers),
    validate(createUploadSchema),
    controller.uploadUrl,
  );
  router.post(
    '/documents/:id/process',
    csrf,
    requireRole(userRoles, managers),
    validate(emptyObjectSchema),
    controller.process,
  );
  router.patch(
    '/documents/:id/publish',
    csrf,
    requireRole(userRoles, managers),
    validate(emptyObjectSchema),
    controller.publish,
  );
  router.patch(
    '/documents/:id/audience',
    csrf,
    requireRole(userRoles, managers),
    validate(updateAudienceSchema),
    controller.updateAudience,
  );
  router.get(
    '/documents/:id/curriculum',
    requireRole(userRoles, allTrainingRoles),
    requireCohortDocumentAccess(config),
    controller.curriculum,
  );
  router.patch(
    '/documents/:id/lessons/:lessonId',
    csrf,
    requireRole(userRoles, managers),
    validate(lessonUpdateSchema),
    controller.updateLesson,
  );
  router.patch(
    '/documents/:id/quizzes/:quizId',
    csrf,
    (_req, _res, next) => {
      if (config.EXAMS_ENABLED)
        throw new AppError(
          409,
          'FINAL_EXAM_REQUIRED',
          'Edita la definición completa del examen.',
        );
      next();
    },
    requireRole(userRoles, managers),
    validate(quizUpdateSchema),
    controller.updateQuiz,
  );
  router.post(
    '/lessons/:lessonId/checkpoint',
    csrf,
    requireRole(userRoles, allTrainingRoles),
    validate(quizSubmissionSchema),
    controller.submitCheckpoint,
  );
  router.post(
    '/quizzes/:quizId/submit',
    csrf,
    (_req, _res, next) => {
      if (config.EXAMS_ENABLED)
        throw new AppError(
          409,
          'FINAL_EXAM_REQUIRED',
          'Responde desde el examen final.',
        );
      next();
    },
    requireRole(userRoles, allTrainingRoles),
    validate(quizSubmissionSchema),
    controller.submitQuiz,
  );

  return router;
}
