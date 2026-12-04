import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import type { AuthCookies } from '../utils/auth-cookies.js';
import { equalSecrets } from '../utils/signed-value.js';

export function requireCsrf(
  appUrl: string,
  cookies: AuthCookies,
): RequestHandler {
  const allowedOrigin = new URL(appUrl).origin;
  return (request, _response, next) => {
    if (
      request.get('Origin') !== allowedOrigin ||
      request.get('Sec-Fetch-Site') === 'cross-site'
    ) {
      throw new AppError(403, 'ORIGIN_FORBIDDEN', 'Origen no permitido');
    }
    const header = request.get('X-CSRF-Token');
    const cookie = cookies.read(request, 'csrf');
    const value = cookies.signed.read(cookie, 'csrf');
    if (
      !header ||
      !cookie ||
      !equalSecrets(header, cookie) ||
      value === null ||
      !equalSecrets(value.split('.')[1] ?? '', cookies.csrfContext(request))
    ) {
      throw new AppError(403, 'CSRF_INVALID', 'Protección CSRF no válida');
    }
    next();
  };
}
