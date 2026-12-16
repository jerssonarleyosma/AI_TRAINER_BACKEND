import type { ErrorRequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import type { ApiError } from '../types/api-response.js';
import type { Logger } from '../utils/logger.js';

function normalizeError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (typeof error === 'object' && error !== null && 'type' in error) {
    if (error.type === 'entity.parse.failed') {
      return new AppError(400, 'INVALID_JSON', 'El cuerpo JSON no es válido');
    }
    if (error.type === 'entity.too.large') {
      return new AppError(
        413,
        'PAYLOAD_TOO_LARGE',
        'El cuerpo de la solicitud excede el límite',
      );
    }
    if (
      error.type === 'encoding.unsupported' ||
      error.type === 'charset.unsupported'
    ) {
      return new AppError(
        415,
        'UNSUPPORTED_ENCODING',
        'Codificación no admitida',
      );
    }
  }
  return new AppError(500, 'INTERNAL_ERROR', 'Error interno del servidor');
}

export function createErrorHandler(log: Logger): ErrorRequestHandler {
  return (error: unknown, request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    const normalized = normalizeError(error);
    if (normalized.code === 'SESSION_BUSY')
      response.setHeader('Retry-After', '1');
    if (normalized.statusCode >= 500) {
      log.error({
        event: 'request_failed',
        statusCode: normalized.statusCode,
        method: request.method,
        path: request.path,
        errorCode: normalized.code,
        message: error instanceof Error ? error.message : normalized.message,
        ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
      });
    }
    const body: ApiError = {
      success: false,
      error: {
        code: normalized.code,
        message:
          normalized.statusCode >= 500
            ? 'Error interno del servidor'
            : normalized.message,
      },
    };
    response.setHeader('Cache-Control', 'no-store');
    response.status(normalized.statusCode).json(body);
  };
}
