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

function normalizeSocialText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[¡!¿?.,;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchSocialShortcut(question: string, title: string): string | null {
  const clean = normalizeSocialText(question);
  if (
    /^(hola|hola como estas|como estas|buenos dias|buenas tardes|buenas noches|que tal|hey|saludos|buenas)(\s+(profe|tutor|formador|asistente))?$/.test(
      clean,
    )
  ) {
    return `¡Hola! Todo muy bien por aquí, listo para acompañarte con «${title}». ¿Qué tema quieres que revisemos?`;
  }
  if (/^(gracias|muchas gracias|mil gracias|ok|okay|listo|perfecto|vale|entendido|genial|excelente)$/.test(clean)) {
    return `¡Con gusto! Seguimos cuando quieras con «${title}». ¿Tienes alguna otra pregunta?`;
  }
  return null;
}

export class TrainingRagService implements RagResponder {
  constructor(
    private readonly repository: RagRepository,
    private readonly ai: RagAiGateway,
    private readonly roles: UserRoleReader,
    private readonly chatGuard?: (token: string) => Promise<unknown>,
  ) { }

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
        ? `Ese detalle puntual no aparece en el material del curso, pero podemos revisar ${sections.join(', ')}. ¿Por cuál prefieres empezar?`
        : 'Ese punto específico no está en este manual. Si quieres, dime qué apartado o tema del curso te gustaría repasar.',
      sources: [],
    };
  }

  private redirected(documentId: string): RagAnswer {
    return {
      documentId,
      status: 'redirected',
      answer:
        'En esta aula te acompaño solo con los temas del curso actual. ¿Qué parte del manual te gustaría revisar?',
      sources: [],
    };
  }

  private socialWithoutEvidence(documentId: string, title: string): RagAnswer {
    return {
      documentId,
      status: 'answered',
      answer: `¡Hola! Todo muy bien por aquí, listo para acompañarte con «${title}». ¿Qué tema quieres revisar hoy?`,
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

    const socialReply = matchSocialShortcut(input.question, document.title);
    if (socialReply) {
      return {
        documentId: id,
        status: 'answered',
        answer: socialReply,
        sources: [],
      };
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
    if (cited.length === 0 && classification.intent === 'social') {
      return {
        documentId: id,
        status: 'answered',
        answer: generated.data.answer,
        sources: [],
      };
    }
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
