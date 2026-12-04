import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import type { LoginRateLimiter } from '../repositories/login-rate-limit.repository.js';
import type { Credentials } from '../types/auth.js';

export function limitLoginAttempts(limiter: LoginRateLimiter): RequestHandler {
  return async (_request, response, next) => {
    const credentials = response.locals['validated'] as Credentials;
    const result = await limiter.consume(credentials.email);
    if (!result.allowed) {
      response.setHeader('Retry-After', result.retryAfter);
      throw new AppError(
        429,
        'LOGIN_RATE_LIMITED',
        'Demasiados intentos. Intenta de nuevo más tarde.',
      );
    }
    next();
  };
}
