import type { z } from 'zod';
import { createUserDataClient } from '../config/supabase.js';
import type { Environment } from '../schemas/env.schema.js';
import { AppError } from '../errors/app-error.js';

export function examDatabaseError(error: {
  code?: string;
  message?: string;
}): AppError {
  if (error.code === '42501')
    return new AppError(403, 'FORBIDDEN', 'Operación no permitida.');
  if (error.code === 'P0002')
    return new AppError(
      404,
      'EXAM_NOT_FOUND',
      'Examen o respuesta no disponible.',
    );
  if (error.code === '22023' || error.code === '22P02')
    return new AppError(
      422,
      'VALIDATION_ERROR',
      'Respuesta o pregunta no válida.',
    );
  const messages = [
    'EXAM_IN_PROGRESS',
    'EXAM_REVISION_CONFLICT',
    'REVIEW_CLOSED',
    'EXAM_NOT_CONFIGURED',
    'FINAL_EXAM_REQUIRED',
    'EXAM_CLOSED',
  ] as const;
  const known = messages.find((message) => message === error.message);
  if (known)
    return new AppError(
      409,
      known,
      'El estado del examen no permite la operación.',
    );
  if (error.message === 'EXAMS_DISABLED')
    return new AppError(
      503,
      'EXAMS_NOT_READY',
      'Los exámenes no están habilitados.',
    );
  return new AppError(
    503,
    'EXAMS_UNAVAILABLE',
    'Los exámenes no están disponibles temporalmente.',
  );
}

export interface ExamRepository {
  call<T>(
    name: string,
    args: Record<string, unknown>,
    token: string,
    schema: z.ZodType<T>,
  ): Promise<T>;
}

export class SupabaseExamRepository implements ExamRepository {
  constructor(
    private readonly config: Environment,
    private readonly fetchImplementation: typeof fetch = globalThis.fetch,
  ) {}

  async call<T>(
    name: string,
    args: Record<string, unknown>,
    token: string,
    schema: z.ZodType<T>,
  ): Promise<T> {
    // name y args son definidos por el servicio; nunca por un nombre RPC del cliente.
    const response = await createUserDataClient(
      this.config,
      token,
      this.fetchImplementation,
    )
      .rpc(name, args)
      .abortSignal(AbortSignal.timeout(10000));
    if (response.error) throw examDatabaseError(response.error);
    const result = schema.safeParse(response.data);
    if (!result.success)
      throw new AppError(
        503,
        'EXAMS_UNAVAILABLE',
        'Respuesta del examen no válida.',
      );
    return result.data;
  }
}
