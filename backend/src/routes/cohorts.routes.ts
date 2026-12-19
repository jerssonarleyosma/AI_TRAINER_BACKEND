import express, { Router } from 'express';
import { CohortsController } from '../controllers/cohorts.controller.js';
import { authenticate } from '../middlewares/authenticate.js';
import { requireCsrf } from '../middlewares/csrf.js';
import { requireRole } from '../middlewares/require-role.middleware.js';
import { CohortsRepository } from '../repositories/cohorts.repository.js';
import type { Environment } from '../schemas/env.schema.js';
import type { SessionService } from '../services/session.service.js';
import type { UserRoleReader } from '../types/roles.js';
import { AuthCookies } from '../utils/auth-cookies.js';

export function createCohortsRouter(
  config: Environment,
  sessions: SessionService,
  userRoles: UserRoleReader,
): Router {
  const router = Router();
  const cookies = new AuthCookies(config);
  const csrf = requireCsrf(config.APP_URL, cookies);
  const controller = new CohortsController(
    new CohortsRepository(config),
    userRoles,
    config,
  );

  router.use(express.json({ limit: '32kb' }));
  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Pragma', 'no-cache');
    next();
  });

  router.get(
    '/',
    authenticate(sessions, cookies),
    requireRole(userRoles, ['admin', 'gerente', 'formador', 'asesor']),
    controller.list,
  );
  router.post(
    '/',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.create,
  );
  router.patch(
    '/:id',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.update,
  );
  router.patch(
    '/:id/days/:dayId',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.updateDay,
  );
  router.post(
    '/:id/days/:dayId/items',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.addDayItem,
  );
  router.delete(
    '/:id/days/:dayId/items/:itemId',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.removeDayItem,
  );
  router.post(
    '/:id/enrollments',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.enrollAdvisor,
  );
  router.post(
    '/:id/enrollments/bulk',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.bulkEnrollAdvisors,
  );
  router.post(
    '/advisors',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.createAdvisor,
  );
  router.get(
    '/:id/calendar',
    authenticate(sessions, cookies),
    requireRole(userRoles, ['admin', 'gerente', 'formador', 'asesor']),
    controller.calendar,
  );
  router.get(
    '/:id/progress',
    authenticate(sessions, cookies),
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.progress,
  );

  return router;
}
