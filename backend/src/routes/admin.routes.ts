import express, { Router } from 'express';
import { AdminController } from '../controllers/admin.controller.js';
import { authenticate } from '../middlewares/authenticate.js';
import { requireCsrf } from '../middlewares/csrf.js';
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
  const csrf = requireCsrf(config.APP_URL, cookies);
  const controller = new AdminController(dashboard, directory);

  router.use(express.json({ limit: '16kb' }));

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
  router.post(
    '/users',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin']),
    validate(
      z
        .object({
          email: z.email().max(254),
          password: z.string().min(8).max(128),
          firstName: z.string().trim().min(1).max(80),
          lastName: z.string().trim().min(1).max(80),
          role: z.enum(adminRoles),
        })
        .strict(),
    ),
    controller.createUser,
  );
  router.patch(
    '/users/:id/role',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin']),
    validate(z.object({ id: z.uuid() }).strict(), 'params'),
    validate(z.object({ role: z.enum(adminRoles) }).strict()),
    controller.updateUserRole,
  );
  router.delete(
    '/users/:id',
    authenticate(sessions, cookies),
    csrf,
    requireRole(userRoles, ['admin']),
    validate(z.object({ id: z.uuid() }).strict(), 'params'),
    controller.deleteUser,
  );

  return router;
}
