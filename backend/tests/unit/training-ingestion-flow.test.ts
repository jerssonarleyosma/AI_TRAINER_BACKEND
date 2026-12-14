import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { parseEnvironment } from '../../src/config/env.js';
import { SupabaseTrainingRepository } from '../../src/repositories/training.repository.js';
import { TrainingIngestionService } from '../../src/services/training-ingestion.service.js';
import { OpenAiTrainingAiService } from '../../src/services/openai-training-ai.service.js';
import { trainingDatabaseDiagnostic } from '../../src/utils/training-database-diagnostic.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

const documentId = '10000000-0000-4000-8000-000000000001';
const ownerId = '20000000-0000-4000-8000-000000000001';
const privateText = 'PRIVATE_DOCUMENT_SENTINEL. '.repeat(30);
const date = '2026-12-14T12:00:00+00:00';
const checkpoint = {
  question: 'Pregunta de control',
  options: ['A', 'B'],
  correctIndex: 0,
  expectedAnswer: 'A',
  feedback: 'La respuesta es A.',
};
const lessons = [1, 2, 3].map((lessonOrder) => ({
  lessonOrder,
  title: 'Título',
  summary: 'Resumen',
  mentorScript: privateText,
  keyPoints: ['Punto'],
  criticalErrors: [],
  checkpointQuestion: checkpoint,
  estimatedMinutes: 5,
}));
const question = {
  lessonOrder: 1,
  questionType: 'single_choice',
  question: 'Pregunta',
  options: ['A', 'B'],
  correctIndices: [0],
  referenceAnswer: '',
  rubric: '',
  explanation: 'La respuesta es A.',
  difficulty: 'basico',
  durationSeconds: 60,
};
const quizzes = [
  question,
  { ...question, questionType: 'multiple_choice', correctIndices: [0, 1] },
  { ...question, questionType: 'true_false', options: ['Verdadero', 'Falso'] },
  {
    ...question,
    questionType: 'open_text',
    options: [],
    correctIndices: [],
    referenceAnswer: 'Referencia',
    rubric: 'Criterio',
  },
];
const row = {
  id: documentId,
  title: 'Manual ficticio',
  description: null,
  campaign: 'Pruebas',
  storage_path: 'pruebas/manual.txt',
  file_name: 'manual.txt',
  mime_type: 'text/plain',
  file_size: Buffer.byteLength(privateText),
  status: 'processing',
  error_message: null,
  created_by: ownerId,
  created_at: date,
  updated_at: date,
};
const curriculum = {
  document: {
    id: documentId,
    title: row.title,
    description: null,
    campaign: 'Pruebas',
    fileName: row.file_name,
    mimeType: row.mime_type,
    fileSize: row.file_size,
    status: 'ready',
    errorMessage: null,
    createdBy: ownerId,
    createdAt: date,
    updatedAt: date,
  },
  lessons: lessons.map((lesson) => ({
    ...lesson,
    id: `30000000-0000-4000-8000-${String(lesson.lessonOrder).padStart(12, '0')}`,
    createdAt: date,
  })),
  quizzes: quizzes.map((quiz, index) => ({
    ...quiz,
    id: `40000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    lessonId: null,
    createdAt: date,
  })),
};

type DatabaseError = {
  code: string;
  message: string;
  details?: string;
  hint?: string;
};
function json(body: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}
function requestUrl(input: Parameters<typeof globalThis.fetch>[0]): string {
  if (input instanceof Request) return input.url;
  return input instanceof URL ? input.href : input;
}
function harness(
  options: {
    enabled?: boolean;
    saveError?: DatabaseError;
    cleanupFails?: boolean;
    aiResponse?: unknown;
    curriculumInvalid?: boolean;
  } = {},
) {
  const enabled = options.enabled ?? true;
  const log = { info: vi.fn(), error: vi.fn() };
  const config = parseEnvironment({
    ...testSupabaseEnvironment,
    EXAMS_ENABLED: String(enabled),
    AI_PROVIDER: 'openai',
    AI_API_KEY: 'PRIVATE_API_KEY_SENTINEL',
    AI_MODEL: 'test-model',
  });
  const databaseFetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation((input, init) => {
      const path = new URL(requestUrl(input)).pathname;
      if (path.endsWith('/training_documents') && init?.method === 'PATCH') {
        const payload = JSON.parse(z.string().parse(init.body)) as {
          status?: string;
        };
        if (payload.status === 'error') {
          return options.cleanupFails
            ? json({ code: '42501', message: privateText }, 403)
            : json({ id: documentId });
        }
        return json(row);
      }
      if (path.includes('/storage/v1/object/'))
        return Promise.resolve(new Response(privateText));
      if (
        path.endsWith('/rpc/training_replace_ingestion_v2') ||
        path.endsWith('/rpc/training_replace_ingestion')
      ) {
        const error =
          options.saveError ??
          (!enabled
            ? { code: 'P0001', message: 'FINAL_EXAM_REQUIRED' }
            : undefined);
        return error ? json(error, 400) : json(null);
      }
      if (path.endsWith('/rpc/training_get_curriculum')) {
        return json(
          options.curriculumInvalid
            ? { private_detail: privateText }
            : curriculum,
        );
      }
      throw new Error('Unexpected simulated database request');
    });
  const aiFetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation((input) => {
      const path = new URL(requestUrl(input)).pathname;
      if (path.endsWith('/embeddings')) {
        return json({
          data: [{ index: 0, embedding: Array<number>(1536).fill(0.1) }],
        });
      }
      const legacyQuizzes = [1, 2, 3].map((lessonOrder) => ({
        lessonOrder,
        question: 'Pregunta',
        options: ['A', 'B'],
        correctIndex: 0,
        explanation: 'La respuesta es A.',
        difficulty: 'basico',
      }));
      return json(
        options.aiResponse ?? {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  lessons,
                  quizzes: enabled ? quizzes : legacyQuizzes,
                }),
              },
              finish_reason: 'stop',
            },
          ],
        },
      );
    });
  const repository = new SupabaseTrainingRepository(config, databaseFetch, log);
  const ai = new OpenAiTrainingAiService(config, aiFetch, log);
  return {
    service: new TrainingIngestionService(repository, ai, config.EXAMS_ENABLED),
    databaseFetch,
    aiFetch,
    log,
  };
}

describe('Ingesta completa del servicio con documento ficticio y red simulada', () => {
  it('extrae texto, valida IA de cuatro tipos, guarda por v2 y devuelve el currículo', async () => {
    const { service, databaseFetch, aiFetch, log } = harness();
    const result = await service.processDocument(
      documentId,
      'PRIVATE_USER_TOKEN_SENTINEL',
    );
    expect(result.document.status).toBe('ready');
    expect(result.lessons).toHaveLength(3);
    expect(result.quizzes).toHaveLength(4);
    expect(aiFetch).toHaveBeenCalledTimes(2);
    const save = databaseFetch.mock.calls.find(([url]) =>
      requestUrl(url).endsWith('/rpc/training_replace_ingestion_v2'),
    );
    expect(save).toBeDefined();
    const body = JSON.parse(z.string().parse(save?.[1]?.body)) as {
      input_lessons: { checkpoint_question: unknown }[];
      input_quizzes: {
        question_type: string;
        correct_index: number | null;
        correct_indices: number[];
      }[];
    };
    expect(body.input_lessons[0]?.checkpoint_question).toEqual(checkpoint);
    expect(body.input_quizzes.map((q) => q.question_type)).toEqual([
      'single_choice',
      'multiple_choice',
      'true_false',
      'open_text',
    ]);
    expect(body.input_quizzes[1]).toMatchObject({
      correct_index: null,
      correct_indices: [0, 1],
    });
    expect(body.input_quizzes[3]).toMatchObject({
      correct_index: null,
      correct_indices: [],
    });
    expect(new Headers(save?.[1]?.headers).get('Authorization')).toBe(
      'Bearer PRIVATE_USER_TOKEN_SENTINEL',
    );
    expect(log.error).not.toHaveBeenCalled();
  });

  it('reproduce flag local apagado + SQL activo sin ocultarlo como fallo genérico', async () => {
    const { service, databaseFetch, log } = harness({ enabled: false });
    await expect(
      service.processDocument(documentId, 'token'),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'FINAL_EXAM_REQUIRED',
    });
    expect(log.error).toHaveBeenCalledWith({
      event: 'training_database_failed',
      trainingDatabaseStage: 'replace_ingestion',
      trainingRpc: 'training_replace_ingestion',
      examMode: false,
      trainingDatabaseCode: 'P0001',
      trainingDatabaseReason: 'FINAL_EXAM_REQUIRED',
    });
    expect(
      databaseFetch.mock.calls.some(([url]) =>
        requestUrl(url).endsWith('/rpc/training_get_curriculum'),
      ),
    ).toBe(false);
  });

  it.each([
    ['42501', 'PRIVATE_DENIED_DETAIL', 'TRAINING_DATABASE_UNAVAILABLE'],
    ['23514', 'PRIVATE_CONSTRAINT_DETAIL', 'TRAINING_DATABASE_UNAVAILABLE'],
    [
      'PGRST202',
      'PRIVATE_SCHEMA_CACHE_DETAIL',
      'TRAINING_DATABASE_UNAVAILABLE',
    ],
    ['P0001', 'EXAMS_DISABLED', 'EXAMS_NOT_READY'],
  ])(
    'diagnostica %s sin exponer detalles, soluciones ni token',
    async (code, message, expected) => {
      const { service, log } = harness({
        saveError: {
          code,
          message,
          details: privateText,
          hint: 'PRIVATE_HINT_SENTINEL',
        },
      });
      await expect(
        service.processDocument(documentId, 'PRIVATE_USER_TOKEN_SENTINEL'),
      ).rejects.toMatchObject({ code: expected });
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({
          trainingDatabaseStage: 'replace_ingestion',
          trainingDatabaseCode: code,
          trainingRpc: 'training_replace_ingestion_v2',
        }),
      );
      const serialized = JSON.stringify(log.error.mock.calls);
      for (const secret of [
        privateText,
        'PRIVATE_HINT_SENTINEL',
        'PRIVATE_USER_TOKEN_SENTINEL',
        'PRIVATE_API_KEY_SENTINEL',
      ]) {
        expect(serialized).not.toContain(secret);
      }
      if (message.startsWith('PRIVATE_'))
        expect(serialized).not.toContain(message);
    },
  );

  it('conserva el error original si falla además marcar processing como error', async () => {
    const { service, log } = harness({
      aiResponse: { choices: [{ message: { content: '{"incomplete":' } }] },
      cleanupFails: true,
    });
    await expect(
      service.processDocument(documentId, 'token'),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: 'AI_PROVIDER_ERROR',
    });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ aiStage: 'generation_json_invalid' }),
    );
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({
        trainingDatabaseStage: 'mark_processing_error',
        trainingDatabaseCode: '42501',
      }),
    );
    expect(JSON.stringify(log.error.mock.calls)).not.toContain(privateText);
  });

  it('distingue guardado exitoso de currículo con contrato inválido', async () => {
    const { service, log } = harness({ curriculumInvalid: true });
    await expect(
      service.processDocument(documentId, 'token'),
    ).rejects.toMatchObject({
      code: 'TRAINING_DATABASE_UNAVAILABLE',
    });
    expect(log.error).toHaveBeenCalledExactlyOnceWith({
      event: 'training_database_failed',
      trainingDatabaseStage: 'curriculum_validation',
    });
  });

  it('no registra códigos o mensajes arbitrarios del proveedor de datos', () => {
    expect(
      trainingDatabaseDiagnostic({ code: privateText, message: privateText }),
    ).toEqual({
      trainingDatabaseCode: 'UNCLASSIFIED',
      trainingDatabaseReason: 'OTHER',
    });
    expect(trainingDatabaseDiagnostic(null)).toEqual({
      trainingDatabaseCode: 'UNCLASSIFIED',
      trainingDatabaseReason: 'OTHER',
    });
  });
});
