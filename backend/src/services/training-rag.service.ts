import { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import {
  ragModelAnswerSchema,
  ragQuestionSchema,
  type RagAnswer,
  type RagConversationTurn,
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

  private insufficient(
    documentId: string,
    sectionTitles: string[] = [],
  ): RagAnswer {
    const sections = [
      ...new Set(sectionTitles.map((title) => title.trim()).filter(Boolean)),
    ]
      .slice(0, 3)
      .map((title) => title.slice(0, 160));
    return {
      documentId,
      status: 'insufficient_context',
      answer: sections.length
        ? `No encuentro en los fragmentos consultados una respuesta exacta. Para seguir estudiando, puedes revisar: ${sections.join(', ')}. ¿Cuál de estos apartados te gustaría repasar?`
        : 'No encontré información suficiente en este material para responder con seguridad. Si me indicas un apartado del manual, lo revisamos juntos.',
      sources: [],
    };
  }

  private redirected(documentId: string): RagAnswer {
    return {
      documentId,
      status: 'redirected',
      answer:
        'Puedo acompañarte únicamente con el material del curso seleccionado. ¿Qué tema o apartado del manual te gustaría revisar?',
      sources: [],
    };
  }

  private socialWithoutEvidence(documentId: string, title: string): RagAnswer {
    return {
      documentId,
      status: 'answered',
      answer: `¡Hola! Te doy la bienvenida al material «${title}». Ahora mismo no encuentro contenido suficiente para resumirlo con precisión, pero podemos empezar por cualquier apartado que quieras estudiar.`,
      sources: [],
    };
  }

  async ask(
    documentId: string,
    question: string,
    auth: AuthContext,
    history: RagConversationTurn[] = [],
  ): Promise<RagAnswer> {
    const id = z.uuid().parse(documentId);
    const input = ragQuestionSchema.parse({ question, history });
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
    const classification = await this.ai.classifyQuestion(
      input.question,
      input.history,
      document.title,
    );
    await this.chatGuard?.(auth.accessToken);
    if (classification.intent === 'off_topic') return this.redirected(id);

    const searchQuery =
      classification.intent === 'social'
        ? `${document.title} temas principales conceptos clave resumen`
        : classification.searchQuery || input.question;
    const vectors = await this.ai.embed([searchQuery], 15000);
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
    await this.chatGuard?.(auth.accessToken);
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
      if (classification.intent === 'social')
        return this.socialWithoutEvidence(id, document.title);
      return this.insufficient(id);
    }

    await this.chatGuard?.(auth.accessToken);
    const generated = ragModelAnswerSchema.safeParse(
      await this.ai.answerQuestion(
        input.question,
        sources.map((chunk) => ({ id: chunk.id, content: chunk.content })),
        input.history,
        classification.intent,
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
    if (!generated.data.supported && classification.intent === 'social')
      return this.socialWithoutEvidence(id, document.title);
    if (!generated.data.supported)
      return this.insufficient(
        id,
        sources.map((chunk) => chunk.section_title ?? ''),
      );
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
