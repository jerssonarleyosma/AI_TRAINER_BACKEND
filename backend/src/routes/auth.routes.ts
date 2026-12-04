import { Router } from 'express';
import { AuthController } from '../controllers/auth.controller.js';
import { AppError } from '../errors/app-error.js';
import { requireCsrf } from '../middlewares/csrf.js';
import { validate } from '../middlewares/validate.js';
import {
  confirmSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from '../schemas/auth.schema.js';
import type { Environment } from '../schemas/env.schema.js';
import type { AuthService } from '../services/auth.service.js';
import { AuthCookies } from '../utils/auth-cookies.js';
import { authenticate } from '../middlewares/authenticate.js';
import type { SessionService } from '../services/session.service.js';
import { z } from 'zod';

export function createAuthRouter(
  config: Environment,
  service: AuthService,
  sessions: SessionService,
): Router {
  const router = Router();
  const cookies = new AuthCookies(config);
  const controller = new AuthController(service, cookies, sessions);
  router.use((_request, response, next) => {
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('Pragma', 'no-cache');
    if (config.NODE_ENV === 'production') {
      throw new AppError(
        503,
        'AUTH_NOT_READY',
        'Autenticación no habilitada en producción',
      );
    }
    next();
  });
  const csrf = requireCsrf(config.APP_URL, cookies);
  router.get('/csrf', controller.csrf);
  router.get('/me', authenticate(sessions, cookies), controller.me);
  router.post(
    '/refresh',
    csrf,
    validate(z.object({}).strict()),
    controller.refresh,
  );
  router.post(
    '/logout',
    csrf,
    validate(z.object({}).strict()),
    controller.logout,
  );
  router.post('/register', csrf, validate(registerSchema), controller.register);
  router.post('/login', csrf, validate(loginSchema), controller.login);
  router.get('/confirm', validate(confirmSchema, 'query'), controller.confirm);
  router.post(
    '/forgot-password',
    csrf,
    validate(forgotPasswordSchema),
    controller.forgotPassword,
  );
  router.post(
    '/reset-password',
    csrf,
    validate(resetPasswordSchema),
    controller.resetPassword,
  );
  return router;
}
