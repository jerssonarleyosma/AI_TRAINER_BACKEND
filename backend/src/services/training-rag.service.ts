import { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import {
  ragModelAnswerSchema,
  ragQuestionSchema,
  type RagAnswer,
} from '../schemas/rag.schema.js';
import type {
  RagAiGateway,
  RagRepository,
  RagResponder,
} from '../types/rag.js';
import type { UserRoleReader } from '../types/roles.js';
import type { AuthContext } from '../types/session.js';

const MIN_SIMILARITY = 0.35;
const MAX_CONTEXT_CHARACTERS = 12000;

export class TrainingRagService implements RagResponder {
  constructor(
    private readonly repository: RagRepository,
    private readonly ai: RagAiGateway,
    private readonly roles: UserRoleReader,
    private readonly chatGuard?: (token: string) => Promise<unknown>,
  ) {}

  private insufficient(documentId: string): RagAnswer {
    return {
      documentId,
      status: 'insufficient_context',
      answer:
        'No encontré información suficiente en este material para responder con seguridad.',
      sources: [],
    };
  }

  async ask(
    documentId: string,
    question: string,
    auth: AuthContext,
  ): Promise<RagAnswer> {
    const id = z.uuid().parse(documentId);
    const input = ragQuestionSchema.parse({ question });
    await this.chatGuard?.(auth.accessToken);
    const roles = await this.roles.getForUser(auth.user.id, auth.accessToken);
    const canManage = roles.some((role) =>
      ['admin', 'formador'].includes(role),
    );
    if (!canManage && !roles.includes('asesor')) {
      throw new AppError(403, 'FORBIDDEN', 'No tienes acceso al material.');
    }
    // Antes de pagar por embeddings, comprobar visibilidad con el JWT del usuario.
    const document = await this.repository.getDocument(id, auth.accessToken);
    if (document.id !== id) {
      throw new AppError(
        503,
        'RAG_DATABASE_UNAVAILABLE',
        'Material no disponible.',
      );
    }
    if (!canManage && document.status !== 'published') {
      throw new AppError(
        404,
        'TRAINING_DOCUMENT_NOT_FOUND',
        'Material no encontrado o no disponible.',
      );
    }
    if (!['ready', 'published'].includes(document.status)) {
      throw new AppError(
        409,
        'TRAINING_DOCUMENT_NOT_READY',
        'El material todavía no está listo para consultas.',
      );
    }
    const vectors = await this.ai.embed([input.question], 15000);
    const embedding = vectors[0];
    if (
      vectors.length !== 1 ||
      !embedding ||
      embedding.length !== 1536 ||
      embedding.some((value) => !Number.isFinite(value)) ||
      !embedding.some((value) => value !== 0)
    ) {
      throw new AppError(502, 'AI_PROVIDER_ERROR', 'Embedding no válido.');
    }
    const matches = await this.repository.match(
      id,
      embedding,
      auth.accessToken,
    );
    if (matches.some((chunk) => chunk.document_id !== id)) {
      throw new AppError(
        503,
        'RAG_DATABASE_UNAVAILABLE',
        'La búsqueda del material no está disponible.',
      );
    }
    const seen = new Set<string>();
    const sources = matches
      .filter((chunk) => Number.isFinite(chunk.similarity))
      .sort((a, b) => b.similarity - a.similarity)
      .filter((chunk) => {
        if (
          chunk.similarity < MIN_SIMILARITY ||
          !chunk.content.trim() ||
          seen.has(chunk.id)
        )
          return false;
        seen.add(chunk.id);
        return true;
      })
      .slice(0, 4)
      .map((chunk) => ({
        ...chunk,
        content: chunk.content.slice(0, MAX_CONTEXT_CHARACTERS / 4),
      }));
    if (sources.length === 0) {
      await this.chatGuard?.(auth.accessToken);
      return this.insufficient(id);
    }

    await this.chatGuard?.(auth.accessToken);
    const generated = ragModelAnswerSchema.safeParse(
      await this.ai.answerQuestion(
        input.question,
        sources.map((chunk) => ({ id: chunk.id, content: chunk.content })),
      ),
    );
    // Un examen puede haber empezado mientras OpenAI respondía.
    await this.chatGuard?.(auth.accessToken);
    if (!generated.success) {
      throw new AppError(
        502,
        'AI_RAG_RESPONSE_INVALID',
        'Respuesta de IA no válida.',
      );
    }
    if (!generated.data.supported) return this.insufficient(id);
    const cited = [...new Set(generated.data.citations)];
    if (
      cited.length === 0 ||
      cited.some((chunkId) => !sources.some((chunk) => chunk.id === chunkId))
    ) {
      throw new AppError(
        502,
        'AI_RAG_RESPONSE_INVALID',
        'La respuesta no contiene referencias válidas al material.',
      );
    }
    return {
      documentId: id,
      status: 'answered',
      answer: generated.data.answer,
      sources: sources
        .filter((chunk) => cited.includes(chunk.id))
        .map((chunk) => ({
          chunkId: chunk.id,
          documentId: id,
          chunkIndex: chunk.chunk_index,
          sectionTitle: chunk.section_title,
          excerpt: chunk.content.slice(0, 500),
          similarity: chunk.similarity,
        })),
    };
  }
}
