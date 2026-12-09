import { Router } from 'express';
import { AdminController } from '../controllers/admin.controller.js';
import { authenticate } from '../middlewares/authenticate.js';
import { requireRole } from '../middlewares/require-role.middleware.js';
import type { Environment } from '../schemas/env.schema.js';
import type { AdminDashboardSummaryReader } from '../types/admin-summary.js';
import type { UserRoleReader } from '../types/roles.js';
import type { SessionService } from '../services/session.service.js';
import { AuthCookies } from '../utils/auth-cookies.js';
import { z } from 'zod';
import { validate } from '../middlewares/validate.js';
import {
  adminRoles,
  type AdminRoleDirectoryReader,
} from '../types/admin-directory.js';

const dayRangeSchema = z
  .object({
    start: z.iso.datetime({ offset: true }),
    end: z.iso.datetime({ offset: true }),
  })
  .strict()
  .refine((range) => {
    const duration = Date.parse(range.end) - Date.parse(range.start);
    return duration >= 20 * 60 * 60 * 1000 && duration <= 28 * 60 * 60 * 1000;
  });

export function createAdminRouter(
  config: Environment,
  sessions: SessionService,
  userRoles: UserRoleReader,
  dashboard: AdminDashboardSummaryReader,
  directory: AdminRoleDirectoryReader,
): Router {
  const router = Router();
  const cookies = new AuthCookies(config);
  const controller = new AdminController(dashboard, directory);

  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Pragma', 'no-cache');
    next();
  });
  router.get(
    '/summary',
    authenticate(sessions, cookies),
    requireRole(userRoles, ['admin']),
    validate(dayRangeSchema, 'query'),
    controller.summary,
  );
  router.get(
    '/roles',
    authenticate(sessions, cookies),
    requireRole(userRoles, ['admin']),
    controller.roleCounts,
  );
  router.get(
    '/roles/:role/users',
    authenticate(sessions, cookies),
    requireRole(userRoles, ['admin']),
    validate(z.object({ role: z.enum(adminRoles) }).strict(), 'params'),
    controller.roleUsers,
  );

  return router;
}
