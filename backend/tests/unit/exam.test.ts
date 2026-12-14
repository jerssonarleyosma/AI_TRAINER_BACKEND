import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import {
  examAnswerSchema,
  examQuestionSchema,
  examCheckpointConfigSchema,
  examPreviewSchema,
} from '../../src/schemas/exam.schema.js';
import { ExamService } from '../../src/services/exam.service.js';
import type { ExamRepository } from '../../src/repositories/exam.repository.js';
import { examDatabaseError } from '../../src/repositories/exam.repository.js';
import { AppError } from '../../src/errors/app-error.js';
import { OpenAiTrainingAiService } from '../../src/services/openai-training-ai.service.js';
import { parseEnvironment } from '../../src/config/env.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

const id = '60000000-0000-4000-8000-000000000001';
const question = {
  questionType: 'single_choice',
  question: '¿Qué acción corresponde?',
  options: ['A', 'B'],
  correctIndices: [0],
  referenceAnswer: '',
  rubric: '',
  explanation: 'A es correcta.',
  difficulty: 'basico',
  durationSeconds: 60,
};
function serviceHarness() {
  const calls = vi.fn<(...args: unknown[]) => Promise<unknown>>();
  const repository: ExamRepository = {
    async call<T>(
      name: string,
      args: Record<string, unknown>,
      token: string,
      schema: z.ZodType<T>,
    ) {
      return schema.parse(await calls(name, args, token));
    },
  };
  const ai = {
    suggestOpenAnswer: vi.fn().mockResolvedValue({
      suggestedCorrect: true,
      reason: 'Cumple la rúbrica.',
    }),
  };
  return { service: new ExamService(repository, ai), calls, ai };
}

describe('Contratos de examen', () => {
  it('el preview no inicia intentos ni acepta soluciones o sumas parciales', async () => {
    const { service, calls, ai } = serviceHarness();
    const preview = {
      documentId: id,
      ready: true,
      questionCount: 5,
      durationSeconds: 300,
    };
    calls.mockResolvedValueOnce(preview);
    await expect(service.preview(id, 'token')).resolves.toEqual(preview);
    expect(calls).toHaveBeenCalledExactlyOnceWith(
      'training_exam_preview',
      { target_document_id: id },
      'token',
    );
    expect(ai.suggestOpenAnswer).not.toHaveBeenCalled();
    expect(
      examPreviewSchema.safeParse({ ...preview, questions: [] }).success,
    ).toBe(false);
    expect(
      examPreviewSchema.safeParse({ ...preview, correctIndices: [0] }).success,
    ).toBe(false);
    expect(
      examPreviewSchema.safeParse({ ...preview, ready: false }).success,
    ).toBe(false);
    expect(
      examPreviewSchema.safeParse({ ...preview, questionCount: 51 }).success,
    ).toBe(false);
    expect(
      examPreviewSchema.safeParse({
        ...preview,
        ready: false,
        durationSeconds: null,
      }).success,
    ).toBe(true);
  });
  it('configura solo el tiempo del checkpoint sin regenerar ni cambiar su solución', async () => {
    const { service, calls, ai } = serviceHarness();
    calls.mockResolvedValueOnce(null);
    await expect(
      service.configureCheckpoint(id, { durationSeconds: 45 }, 'token'),
    ).resolves.toBeNull();
    expect(calls).toHaveBeenCalledExactlyOnceWith(
      'training_exam_configure_checkpoint',
      { target_lesson_id: id, duration_seconds: 45 },
      'token',
    );
    expect(ai.suggestOpenAnswer).not.toHaveBeenCalled();
    for (const durationSeconds of [null, 0, 14, 3601, 1.5]) {
      expect(
        examCheckpointConfigSchema.safeParse({ durationSeconds }).success,
      ).toBe(false);
    }
    expect(
      examCheckpointConfigSchema.safeParse({
        durationSeconds: 60,
        correctIndex: 1,
      }).success,
    ).toBe(false);
  });
  it('consulta configuración de checkpoints con el JWT del revisor', async () => {
    const { service, calls } = serviceHarness();
    calls.mockResolvedValueOnce({
      documentId: id,
      checkpoints: [
        {
          lessonId: id,
          title: 'Lección ficticia',
          checkpoint: {},
          durationSeconds: null,
          includedInExam: true,
          valid: false,
        },
      ],
    });
    await expect(
      service.checkpointConfiguration(id, 'token'),
    ).resolves.toMatchObject({
      checkpoints: [{ valid: false, durationSeconds: null }],
    });
    expect(calls).toHaveBeenCalledExactlyOnceWith(
      'training_exam_checkpoint_configuration',
      { target_document_id: id },
      'token',
    );
  });
  it('genera los cuatro tipos con el formato que requiere la nueva ingesta', async () => {
    const checkpoint = {
      question: 'Pregunta',
      options: ['A', 'B'],
      correctIndex: 0,
      expectedAnswer: 'A',
      feedback: 'Explicación',
    };
    const content = {
      lessons: [1, 2, 3].map((lessonOrder) => ({
        lessonOrder,
        title: 'Título',
        summary: 'Resumen',
        mentorScript: 'Guion',
        keyPoints: ['Punto'],
        criticalErrors: [],
        checkpointQuestion: checkpoint,
        estimatedMinutes: 5,
      })),
      quizzes: [
        { ...question, lessonOrder: 1 },
        {
          ...question,
          lessonOrder: 1,
          questionType: 'multiple_choice',
          correctIndices: [0, 1],
        },
        {
          ...question,
          lessonOrder: 2,
          questionType: 'true_false',
          options: ['Verdadero', 'Falso'],
        },
        {
          ...question,
          lessonOrder: 3,
          questionType: 'open_text',
          options: [],
          correctIndices: [],
          referenceAnswer: 'Referencia',
          rubric: 'Debe justificar',
        },
      ],
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(content) } }],
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const ai = new OpenAiTrainingAiService(
      parseEnvironment({
        ...testSupabaseEnvironment,
        AI_PROVIDER: 'openai',
        AI_API_KEY: 'test-key',
        AI_MODEL: 'test-model',
      }),
      fetch,
    );
    const result = await ai.generateLessons('Manual', 'Texto de prueba', true);
    expect(result.quizzes).toHaveLength(4);
    expect(result.quizzes[3]?.correctIndex).toBeNull();
  });
  it('la sugerencia OpenAI es estructurada y no confirma ninguna nota', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  suggestedCorrect: false,
                  reason: 'Falta justificar.',
                }),
              },
            },
          ],
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const ai = new OpenAiTrainingAiService(
      parseEnvironment({
        ...testSupabaseEnvironment,
        AI_PROVIDER: 'openai',
        AI_API_KEY: 'test-key',
        AI_MODEL: 'test-model',
      }),
      fetch,
    );
    await expect(
      ai.suggestOpenAnswer({
        submissionId: id,
        revision: 0,
        question: 'Pregunta',
        answer: 'Respuesta',
        referenceAnswer: 'Referencia',
        rubric: 'Justificar.',
      }),
    ).resolves.toEqual({
      suggestedCorrect: false,
      reason: 'Falta justificar.',
    });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[0]).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
  });
  it('admite los cuatro tipos y valida sus soluciones sin puntos parciales', () => {
    expect(examQuestionSchema.safeParse(question).success).toBe(true);
    expect(
      examQuestionSchema.safeParse({
        ...question,
        questionType: 'multiple_choice',
        correctIndices: [0, 1],
      }).success,
    ).toBe(true);
    expect(
      examQuestionSchema.safeParse({
        ...question,
        questionType: 'true_false',
        options: ['Verdadero', 'Falso'],
      }).success,
    ).toBe(true);
    expect(
      examQuestionSchema.safeParse({
        ...question,
        questionType: 'open_text',
        options: [],
        correctIndices: [],
        referenceAnswer: 'Respuesta esperada.',
        rubric: 'Debe justificar la decisión.',
      }).success,
    ).toBe(true);
    expect(
      examQuestionSchema.safeParse({ ...question, correctIndices: [0, 0] })
        .success,
    ).toBe(false);
    expect(
      examQuestionSchema.safeParse({ ...question, questionType: 'open_text' })
        .success,
    ).toBe(false);
    expect(
      examQuestionSchema.safeParse({ ...question, durationSeconds: null })
        .success,
    ).toBe(false);
  });
  it('el asesor no puede adjuntar su nota ni repetir opciones', () => {
    expect(
      examAnswerSchema.safeParse({ selectedIndices: [0, 0] }).success,
    ).toBe(false);
    expect(
      examAnswerSchema.safeParse({ text: 'Respuesta', isCorrect: true })
        .success,
    ).toBe(false);
  });
  it('la IA solo sugiere: no llama al RPC de confirmación', async () => {
    const { service, calls, ai } = serviceHarness();
    calls
      .mockResolvedValueOnce({
        submissionId: id,
        revision: 3,
        question: 'Pregunta',
        answer: 'Respuesta',
        referenceAnswer: 'Referencia',
        rubric: 'Criterio',
      })
      .mockResolvedValueOnce(id);
    await expect(service.suggest(id, 'user-token')).resolves.toMatchObject({
      suggestionId: id,
      answerRevision: 3,
    });
    expect(ai.suggestOpenAnswer).toHaveBeenCalledOnce();
    expect(calls.mock.calls.map(([name]) => name)).toEqual([
      'training_exam_review_material',
      'training_exam_store_suggestion',
    ]);
    expect(calls.mock.calls[1]?.[1]).not.toHaveProperty('decision');
  });
  it('un revisor no autorizado no produce gastos de IA', async () => {
    const { service, calls, ai } = serviceHarness();
    calls.mockRejectedValueOnce(
      new AppError(404, 'EXAM_NOT_FOUND', 'No disponible.'),
    );
    await expect(service.suggest(id, 'token')).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(ai.suggestOpenAnswer).not.toHaveBeenCalled();
  });
  it('solo la acción humana llama al RPC de confirmación', async () => {
    const { service, calls } = serviceHarness();
    calls.mockRejectedValueOnce(
      new AppError(409, 'REVIEW_CLOSED', 'Ya evaluado.'),
    );
    await expect(
      service.review(
        id,
        {
          expectedRevision: 3,
          isCorrect: false,
          feedback: 'No satisface el criterio.',
        },
        'teacher-token',
      ),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(calls).toHaveBeenCalledWith(
      'training_exam_review',
      {
        target_submission_id: id,
        expected_revision: 3,
        decision: false,
        feedback: 'No satisface el criterio.',
        source_suggestion_id: null,
      },
      'teacher-token',
    );
  });
  it('no expone errores crudos de SQL', () => {
    expect(
      examDatabaseError({ code: 'XX000', message: 'postgresql://secreto' })
        .message,
    ).not.toContain('secreto');
    expect(
      examDatabaseError({ code: 'P0001', message: 'EXAM_IN_PROGRESS' }),
    ).toMatchObject({
      statusCode: 409,
      code: 'EXAM_IN_PROGRESS',
    });
  });
});
