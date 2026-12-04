import type { RequestHandler } from 'express';
import type { SessionService } from '../services/session.service.js';
import type { AuthCookies } from '../utils/auth-cookies.js';

export function authenticate(
  service: SessionService,
  cookies: AuthCookies,
): RequestHandler {
  return async (request, response, next) => {
    response.locals['auth'] = await service.authenticate(
      cookies.read(request, 'session'),
    );
    next();
  };
}
