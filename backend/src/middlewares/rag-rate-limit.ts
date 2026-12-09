import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import type { LoginRateLimiter } from '../repositories/login-rate-limit.repository.js';
import type { AuthContext } from '../types/session.js';

export function limitRagQuestions(limiter: LoginRateLimiter): RequestHandler {
  return async (_request, response, next) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    if (!auth) throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida.');
    let result;
    try {
      result = await limiter.consume(auth.user.id);
    } catch {
      throw new AppError(
        503,
        'RAG_UNAVAILABLE',
        'Las consultas no están disponibles temporalmente.',
      );
    }
    if (!result.allowed) {
      response.setHeader('Retry-After', result.retryAfter);
      throw new AppError(
        429,
        'RAG_RATE_LIMITED',
        'Demasiadas preguntas. Intenta de nuevo más tarde.',
      );
    }
    next();
  };
}
