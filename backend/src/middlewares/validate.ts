import type { RequestHandler } from 'express';
import type { z } from 'zod';
import { AppError } from '../errors/app-error.js';

export function validate<T>(
  schema: z.ZodType<T>,
  target: 'body' | 'query' | 'params' = 'body',
): RequestHandler {
  return (request, response, next) => {
    if (target === 'body' && !request.is('application/json')) {
      throw new AppError(
        415,
        'JSON_REQUIRED',
        'Se requiere Content-Type application/json',
      );
    }
    const input: unknown =
      target === 'body'
        ? request.body
        : target === 'query'
          ? request.query
          : request.params;
    const result = schema.safeParse(input);
    if (!result.success) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'Datos de entrada no válidos',
      );
    }
    response.locals['validated'] = result.data;
    next();
  };
}
