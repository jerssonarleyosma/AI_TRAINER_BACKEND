import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { parseEnvironment } from '../../src/config/env.js';
import { OpenAiTrainingAiService } from '../../src/services/openai-training-ai.service.js';
import { safeAiValidationIssues } from '../../src/utils/ai-diagnostic.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

const privateText = 'PRIVATE_DOCUMENT_AND_MODEL_OUTPUT_SENTINEL';
const config = parseEnvironment({
  ...testSupabaseEnvironment,
  AI_PROVIDER: 'openai',
  AI_API_KEY: 'PRIVATE_API_KEY_SENTINEL',
  AI_MODEL: 'test-model',
});

function material() {
  const question = {
    questionType: 'single_choice',
    question: privateText,
    options: ['A', 'B'],
    correctIndices: [0],
    referenceAnswer: '',
    rubric: '',
    explanation: 'A es correcta.',
    difficulty: 'basico',
    durationSeconds: 60,
    lessonOrder: 1,
  };
  return {
    lessons: [1, 2, 3].map((lessonOrder) => ({
      lessonOrder,
      title: privateText,
      summary: privateText,
      mentorScript: privateText,
      keyPoints: [privateText],
      criticalErrors: [],
      estimatedMinutes: 5,
      checkpointQuestion: {
        question: privateText,
        options: ['A', 'B'],
        correctIndex: 0,
        expectedAnswer: privateText,
        feedback: privateText,
      },
    })),
    quizzes: [
      question,
      { ...question, questionType: 'multiple_choice', correctIndices: [0, 1] },
      {
        ...question,
        questionType: 'true_false',
        options: ['Verdadero', 'Falso'],
      },
      {
        ...question,
        questionType: 'open_text',
        options: [],
        correctIndices: [],
        referenceAnswer: privateText,
        rubric: privateText,
      },
    ],
  };
}

function completion(content: unknown, finishReason = 'stop') {
  return {
    choices: [
      {
        message: { content: JSON.stringify(content) },
        finish_reason: finishReason,
      },
    ],
  };
}
function harness(response: unknown, status = 200) {
  const log = { info: vi.fn(), error: vi.fn() };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(new Response(JSON.stringify(response), { status }));
  return {
    service: new OpenAiTrainingAiService(config, fetch, log),
    fetch,
    log,
  };
}
function expectPrivate(log: { error: ReturnType<typeof vi.fn> }) {
  const entries = JSON.stringify(log.error.mock.calls);
  expect(entries).not.toContain(privateText);
  expect(entries).not.toContain(config.AI_API_KEY);
  expect(entries).not.toContain('Authorization');
  expect(entries).not.toContain('Bearer');
}

describe('Diagnóstico seguro de generación IA (red simulada)', () => {
  it('reproduce seis rechazos custom de preguntas y ahora distingue cada regla', async () => {
    const content = material();
    const [single, multiple, trueFalse, open] = content.quizzes;
    if (!single || !multiple || !trueFalse || !open)
      throw new Error('Fixture incompleto');
    content.quizzes = [
      { ...single, correctIndices: [] },
      { ...multiple, correctIndices: [0] },
      { ...trueFalse, options: ['Falso', 'Verdadero'] },
      { ...open },
      { ...single, correctIndices: [2] },
      { ...multiple, correctIndices: [0, 0] },
      { ...trueFalse, correctIndices: [] },
    ];
    const { service, log, fetch } = harness(completion(content));
    await expect(
      service.generateLessons(privateText, privateText, true),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    expect(log.error).toHaveBeenCalledExactlyOnceWith({
      event: 'training_ai_failed',
      aiStage: 'generation_schema_invalid',
      aiEndpoint: 'chat/completions',
      examMode: true,
      validationIssues: [
        {
          field: 'quizzes.0.correctIndices',
          code: 'custom',
          rule: 'single_correct_index_count',
        },
        {
          field: 'quizzes.1.correctIndices',
          code: 'custom',
          rule: 'multiple_correct_indices_count',
        },
        {
          field: 'quizzes.2.options',
          code: 'custom',
          rule: 'true_false_options_order',
        },
        {
          field: 'quizzes.4.correctIndices',
          code: 'custom',
          rule: 'correct_index_in_options',
        },
        {
          field: 'quizzes.5.correctIndices',
          code: 'custom',
          rule: 'correct_indices_unique',
        },
        {
          field: 'quizzes.6.correctIndices',
          code: 'custom',
          rule: 'true_false_correct_index_count',
        },
      ],
    });
    expect(fetch).toHaveBeenCalledOnce();
    expectPrivate(log);
  });

  it('envía cuatro variantes estrictas e instrucciones de índices, sin cambiar el presupuesto', async () => {
    const { service, fetch } = harness(completion(material()));
    await service.generateLessons(privateText, privateText, true);
    const body = z
      .object({
        max_tokens: z.number(),
        response_format: z.object({
          type: z.literal('json_schema'),
          json_schema: z.object({
            strict: z.literal(true),
            schema: z.object({
              type: z.literal('object'),
              properties: z.object({
                quizzes: z.object({
                  items: z.object({
                    anyOf: z
                      .array(
                        z.object({
                          type: z.literal('object'),
                          additionalProperties: z.literal(false),
                        }),
                      )
                      .length(4),
                  }),
                }),
              }),
            }),
          }),
        }),
        messages: z.array(z.object({ role: z.string(), content: z.string() })),
      })
      .parse(
        JSON.parse(z.string().parse(fetch.mock.calls[0]?.[1]?.body)) as unknown,
      );
    expect(body.max_tokens).toBe(8192);
    expect(body.messages[0]?.content).toContain('DESDE CERO');
    expect(body.messages[0]?.content).toContain(
      'al menos DOS índices correctos distintos',
    );
    expect(body.messages[0]?.content).toContain(
      'No dejes correctIndices vacío',
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('el diagnóstico de regla no permite params o mensajes arbitrarios', () => {
    const result = z
      .string()
      .superRefine((_value, ctx) => {
        ctx.addIssue({
          code: 'custom',
          path: [privateText],
          params: { rule: privateText },
          message: privateText,
        });
      })
      .safeParse('valor ficticio');
    if (result.success) throw new Error('Se esperaba error');
    expect(safeAiValidationIssues(result.error.issues)).toEqual([
      { field: 'unknown', code: 'custom' },
    ]);
  });
  it.each([
    [{ bad_response: privateText }, 'embeddings_response_invalid'],
    [{ data: [] }, 'embeddings_response_invalid'],
    [{ data: [{ index: 0, embedding: [0.1] }] }, 'embeddings_vector_invalid'],
    [
      { data: [{ index: 1, embedding: Array<number>(1536).fill(0.1) }] },
      'embeddings_vector_invalid',
    ],
  ])(
    'distingue embeddings inválidos sin registrar vectores ni fragmentos',
    async (response, aiStage) => {
      const { service, log, fetch } = harness(response);
      await expect(service.embed([privateText])).rejects.toMatchObject({
        code: 'AI_PROVIDER_ERROR',
      });
      expect(log.error).toHaveBeenCalledExactlyOnceWith({
        event: 'training_ai_failed',
        aiStage,
        aiEndpoint: 'embeddings',
      });
      expect(fetch).toHaveBeenCalledOnce();
      expectPrivate(log);
      expect(JSON.stringify(log.error.mock.calls)).not.toContain('0.1');
    },
  );

  it('acepta los cuatro tipos, conserva soluciones y no genera logs de fallo', async () => {
    const { service, log, fetch } = harness(completion(material()));
    const result = await service.generateLessons(
      privateText,
      privateText,
      true,
    );
    expect(result.quizzes).toHaveLength(4);
    expect(result.quizzes[1]).toMatchObject({
      correctIndices: [0, 1],
      correctIndex: null,
    });
    expect(result.quizzes[3]).toMatchObject({
      questionType: 'open_text',
      rubric: privateText,
    });
    expect(log.error).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('conserva el formato de generación legacy', async () => {
    const content = material();
    const quizzes = [1, 2, 3].map((lessonOrder) => ({
      lessonOrder,
      question: privateText,
      options: ['A', 'B'],
      correctIndex: 0,
      explanation: 'Explicación',
      difficulty: 'basico',
    }));
    const { service, log } = harness(completion({ ...content, quizzes }));
    await expect(
      service.generateLessons(privateText, privateText),
    ).resolves.toHaveProperty('quizzes', quizzes);
    expect(log.error).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'AI_REQUEST_REJECTED'],
    [401, 'AI_ACCESS_DENIED'],
    [403, 'AI_ACCESS_DENIED'],
    [404, 'AI_MODEL_UNAVAILABLE'],
    [429, 'AI_QUOTA_OR_RATE_LIMIT'],
    [500, 'AI_PROVIDER_ERROR'],
    [503, 'AI_PROVIDER_ERROR'],
  ])(
    'clasifica HTTP %i sin registrar cuerpo o credenciales y sin reintentar',
    async (status, code) => {
      const { service, log, fetch } = harness(
        { error: { message: privateText } },
        status,
      );
      await expect(
        service.generateLessons(privateText, privateText, true),
      ).rejects.toMatchObject({ code, statusCode: 502 });
      expect(log.error).toHaveBeenCalledExactlyOnceWith({
        event: 'training_ai_failed',
        aiStage: 'provider_http_rejected',
        aiEndpoint: 'chat/completions',
        upstreamStatus: status,
      });
      expect(fetch).toHaveBeenCalledOnce();
      expectPrivate(log);
    },
  );

  it('no registra excepciones de transporte crudas', async () => {
    const { service, fetch, log } = harness(null);
    fetch.mockRejectedValueOnce(new Error(privateText));
    await expect(
      service.generateLessons(privateText, privateText, true),
    ).rejects.toMatchObject({
      code: 'AI_PROVIDER_UNAVAILABLE',
      statusCode: 503,
    });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ aiStage: 'provider_transport_failed' }),
    );
    expect(fetch).toHaveBeenCalledOnce();
    expectPrivate(log);
  });

  it('distingue JSON HTTP inválido del JSON generado inválido', async () => {
    const { service, fetch, log } = harness(null);
    fetch.mockResolvedValueOnce(new Response(privateText, { status: 200 }));
    await expect(
      service.generateLessons(privateText, privateText, true),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ aiStage: 'provider_json_invalid' }),
    );
    expectPrivate(log);
    const generated = harness({
      choices: [{ message: { content: `{"text":"${privateText}` } }],
    });
    await expect(
      generated.service.generateLessons(privateText, privateText, true),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    expect(generated.log.error).toHaveBeenCalledWith(
      expect.objectContaining({ aiStage: 'generation_json_invalid' }),
    );
    expectPrivate(generated.log);
  });

  it.each([
    [{ choices: [] }, 'generation_response_invalid'],
    [
      { choices: [{ message: { content: null, refusal: privateText } }] },
      'generation_refused',
    ],
    [
      {
        choices: [
          { message: { content: null }, finish_reason: 'content_filter' },
        ],
      },
      'generation_refused',
    ],
    [completion(material(), 'length'), 'generation_truncated'],
  ])(
    'distingue respuesta vacía, negativa y truncamiento sin exponer texto',
    async (response, aiStage) => {
      const { service, log, fetch } = harness(response);
      await expect(
        service.generateLessons(privateText, privateText, true),
      ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR', statusCode: 502 });
      expect(log.error).toHaveBeenCalledExactlyOnceWith({
        event: 'training_ai_failed',
        aiEndpoint: 'chat/completions',
        aiStage,
        examMode: true,
      });
      expect(fetch).toHaveBeenCalledOnce();
      expectPrivate(log);
    },
  );

  it('identifica duración inválida sin cambiar ni reparar automáticamente la pregunta', async () => {
    const content = material();
    content.quizzes[0]!.durationSeconds = 14;
    const { service, log } = harness(completion(content));
    await expect(
      service.generateLessons(privateText, privateText, true),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({
        aiStage: 'generation_schema_invalid',
        validationIssues: [
          { field: 'quizzes.0.durationSeconds', code: 'too_small' },
        ],
      }),
    );
    expectPrivate(log);
  });

  it('identifica la solución de checkpoint fuera de rango', async () => {
    const content = material();
    content.lessons[0]!.checkpointQuestion.correctIndex = 5;
    const { service, log } = harness(completion(content));
    await expect(
      service.generateLessons(privateText, privateText, true),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({
        validationIssues: [
          {
            field: 'lessons.0.checkpointQuestion.correctIndex',
            code: 'custom',
          },
        ],
      }),
    );
    expectPrivate(log);
  });

  it.each([
    ['missing_types', 'quizzes.questionType'],
    ['duplicate_orders', 'lessons.lessonOrder'],
    ['unknown_lesson', 'quizzes.lessonOrder'],
  ])(
    'identifica regla de examen %s sin omitir validaciones',
    async (scenario, field) => {
      const content = material();
      if (scenario === 'missing_types')
        content.quizzes = Array.from({ length: 4 }, () => ({
          ...content.quizzes[0]!,
        }));
      if (scenario === 'duplicate_orders') content.lessons[1]!.lessonOrder = 1;
      if (scenario === 'unknown_lesson') content.quizzes[0]!.lessonOrder = 8;
      const { service, log, fetch } = harness(completion(content));
      await expect(
        service.generateLessons(privateText, privateText, true),
      ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
      expect(log.error).toHaveBeenCalledWith(
        expect.objectContaining({
          validationIssues: [{ field, code: 'custom' }],
        }),
      );
      expect(fetch).toHaveBeenCalledOnce();
      expectPrivate(log);
    },
  );

  it('nunca registra nombres de propiedades desconocidas producidas por la IA', async () => {
    const { service, log } = harness(
      completion({ ...material(), [privateText]: privateText }),
    );
    await expect(
      service.generateLessons(privateText, privateText, true),
    ).rejects.toMatchObject({ code: 'AI_PROVIDER_ERROR' });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({
        validationIssues: [{ field: 'material', code: 'unrecognized_keys' }],
      }),
    );
    expectPrivate(log);
  });

  it('limita las incidencias y sanea paths arbitrarios, no solo los valores', () => {
    const result = z.object({ [privateText]: z.string() }).safeParse({});
    if (result.success) throw new Error('Se esperaba un error de esquema');
    const issues = Array.from({ length: 12 }, () => result.error.issues[0]!);
    expect(safeAiValidationIssues(issues)).toEqual(
      Array.from({ length: 8 }, () => ({
        field: 'unknown',
        code: 'invalid_type',
      })),
    );
    expect(JSON.stringify(safeAiValidationIssues(issues))).not.toContain(
      privateText,
    );
  });
});
