import type { RequestHandler } from 'express';
import type { ApiSuccess } from '../types/api-response.js';

export const getHealth: RequestHandler<
  Record<string, never>,
  ApiSuccess<{ status: 'ok' }>
> = (_request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.status(200).json({
    success: true,
    data: { status: 'ok' },
    message: 'Backend operativo',
  });
};
