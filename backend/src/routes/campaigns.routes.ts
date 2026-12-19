import express, { Router } from 'express';
import { CampaignsController } from '../controllers/campaigns.controller.js';
import { authenticate } from '../middlewares/authenticate.js';
import { requireCsrf } from '../middlewares/csrf.js';
import { requireRole } from '../middlewares/require-role.middleware.js';
import { CampaignsRepository } from '../repositories/campaigns.repository.js';
import type { Environment } from '../schemas/env.schema.js';
import type { SessionService } from '../services/session.service.js';
import type { UserRoleReader } from '../types/roles.js';
import { AuthCookies } from '../utils/auth-cookies.js';

export function createCampaignsRouter(
  config: Environment,
  sessions: SessionService,
  userRoles: UserRoleReader,
): Router {
  const router = Router();
  const cookies = new AuthCookies(config);
  const csrf = requireCsrf(config.APP_URL, cookies);
  const controller = new CampaignsController(new CampaignsRepository(config));

  router.use(express.json({ limit: '32kb' }));
  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Pragma', 'no-cache');
    next();
  });

  router.get(
    '/',
    authenticate(sessions, cookies),
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.list,
  );
  router.post(
    '/',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente']),
    controller.create,
  );
  router.patch(
    '/:id',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente']),
    controller.update,
  );
  router.delete(
    '/:id',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente']),
    controller.remove,
  );
  router.post(
    '/:id/formadores',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente']),
    controller.assignFormador,
  );
  router.delete(
    '/:id/formadores/:formadorId',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin', 'gerente']),
    controller.removeFormador,
  );
  router.get(
    '/directory/formadores',
    authenticate(sessions, cookies),
    requireRole(userRoles, ['admin', 'gerente']),
    controller.listFormadores,
  );
  router.get(
    '/directory/asesores',
    authenticate(sessions, cookies),
    requireRole(userRoles, ['admin', 'gerente', 'formador']),
    controller.listAsesores,
  );

  return router;
}
