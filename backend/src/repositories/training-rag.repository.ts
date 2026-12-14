import { z } from 'zod';
import { createUserDataClient } from '../config/supabase.js';
import { AppError } from '../errors/app-error.js';
import type { Environment } from '../schemas/env.schema.js';
import { ragMatchSchema, type RagMatch } from '../schemas/rag.schema.js';
import type { RagRepository } from '../types/rag.js';

const documentSchema = z.object({
  id: z.uuid(),
  title: z.string().max(2000),
  status: z.enum(['uploaded', 'processing', 'ready', 'published', 'error']),
});
const vectorSchema = z
  .array(z.number().finite())
  .length(1536)
  .refine((values) => values.some((value) => value !== 0));

function unavailable(): AppError {
  return new AppError(
    503,
    'RAG_DATABASE_UNAVAILABLE',
    'La búsqueda del material no está disponible.',
  );
}

export class SupabaseTrainingRagRepository implements RagRepository {
  constructor(
    private readonly config: Environment,
    private readonly fetchImplementation: typeof fetch = globalThis.fetch,
  ) {}

  async getDocument(documentId: string, accessToken: string) {
    const id = z.uuid().parse(documentId);
    const { data, error } = await createUserDataClient(
      this.config,
      accessToken,
      this.fetchImplementation,
    )
      .from('training_documents')
      .select('id,title,status')
      .eq('id', id)
      .abortSignal(AbortSignal.timeout(6000))
      .maybeSingle();
    if (error) throw unavailable();
    if (!data) {
      throw new AppError(
        404,
        'TRAINING_DOCUMENT_NOT_FOUND',
        'Material no encontrado o no disponible.',
      );
    }
    const result = documentSchema.safeParse(data);
    if (!result.success || result.data.id !== id) throw unavailable();
    return result.data;
  }

  async match(
    documentId: string,
    embedding: number[],
    accessToken: string,
  ): Promise<RagMatch[]> {
    const id = z.uuid().parse(documentId);
    const vector = vectorSchema.safeParse(embedding);
    if (!vector.success) throw unavailable();
    const response = await createUserDataClient(
      this.config,
      accessToken,
      this.fetchImplementation,
    )
      .rpc('match_document_chunks', {
        query_embedding: vector.data,
        match_count: 4,
        filter_document_id: id,
      })
      .abortSignal(AbortSignal.timeout(6000));
    if (response.error) {
      if (response.error.message === 'EXAM_IN_PROGRESS') {
        throw new AppError(
          409,
          'EXAM_IN_PROGRESS',
          'Chat bloqueado durante el examen.',
        );
      }
      if (response.error.code === '42501') {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Acceso no permitido al material.',
        );
      }
      throw unavailable();
    }
    const parsed = z.array(ragMatchSchema).max(4).safeParse(response.data);
    if (
      !parsed.success ||
      parsed.data.some((chunk) => chunk.document_id !== id)
    ) {
      throw unavailable();
    }
    return parsed.data;
  }
}
