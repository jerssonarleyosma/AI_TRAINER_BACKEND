import { z } from 'zod';
import type { ExamQuestionRule } from './exam-question-rules.js';

export const examCheckpointConfigSchema = z
  .object({ durationSeconds: z.number().int().min(15).max(3600) })
  .strict();

export const examPreviewSchema = z
  .object({
    documentId: z.uuid(),
    ready: z.boolean(),
    questionCount: z.number().int().nonnegative(),
    durationSeconds: z.number().int().positive().nullable(),
  })
  .strict()
  .refine(
    (value) =>
      value.ready === (value.durationSeconds !== null) &&
      (!value.ready || (value.questionCount >= 1 && value.questionCount <= 50)),
  );

// Solo para el propietario formador/admin: permite detectar checkpoints inválidos
// sin descartarlos ni inventar soluciones al leer contenido legacy.
export const examCheckpointConfigurationSchema = z.object({
  documentId: z.uuid(),
  checkpoints: z.array(
    z.object({
      lessonId: z.uuid(),
      title: z.string().nullable(),
      checkpoint: z.unknown(),
      durationSeconds: z.number().int().min(15).max(3600).nullable(),
      includedInExam: z.boolean(),
      valid: z.boolean(),
    }),
  ),
});

export const examQuestionSchema = z
  .object({
    questionType: z.enum([
      'single_choice',
      'multiple_choice',
      'true_false',
      'open_text',
    ]),
    question: z.string().trim().min(1).max(2000),
    options: z.array(z.string().trim().min(1).max(500)).max(8),
    correctIndices: z.array(z.number().int().min(0).max(7)).max(8),
    referenceAnswer: z.string().trim().max(8000),
    rubric: z.string().trim().max(8000),
    explanation: z.string().trim().min(1).max(4000),
    difficulty: z.enum(['basico', 'intermedio', 'critico']),
    durationSeconds: z.number().int().min(15).max(3600),
  })
  .strict()
  .superRefine((q, ctx) => {
    const reject = (
      field: keyof typeof q,
      rule: ExamQuestionRule,
      message: string,
    ) =>
      ctx.addIssue({
        code: 'custom',
        path: [field],
        params: { rule },
        message,
      });
    if (q.questionType === 'open_text') {
      if (q.options.length !== 0)
        reject(
          'options',
          'open_options_empty',
          'Una pregunta abierta no tiene opciones.',
        );
      if (q.correctIndices.length !== 0)
        reject(
          'correctIndices',
          'open_indices_empty',
          'Una pregunta abierta no tiene índices correctos.',
        );
      if (q.referenceAnswer.length === 0)
        reject(
          'referenceAnswer',
          'open_reference_required',
          'La respuesta de referencia es obligatoria.',
        );
      if (q.rubric.length === 0)
        reject('rubric', 'open_rubric_required', 'La rúbrica es obligatoria.');
    } else {
      if (q.options.length < 2)
        reject(
          'options',
          'closed_options_count',
          'Se requieren al menos dos opciones.',
        );
      if (new Set(q.correctIndices).size !== q.correctIndices.length)
        reject(
          'correctIndices',
          'correct_indices_unique',
          'Los índices correctos no deben repetirse.',
        );
      if (q.correctIndices.some((i) => i >= q.options.length))
        reject(
          'correctIndices',
          'correct_index_in_options',
          'Cada índice debe corresponder a una opción existente, empezando desde cero.',
        );
      if (q.questionType === 'single_choice' && q.correctIndices.length !== 1)
        reject(
          'correctIndices',
          'single_correct_index_count',
          'Selección única requiere exactamente un índice correcto.',
        );
      if (q.questionType === 'multiple_choice' && q.correctIndices.length < 2)
        reject(
          'correctIndices',
          'multiple_correct_indices_count',
          'Selección múltiple requiere al menos dos índices correctos distintos.',
        );
      if (q.questionType === 'true_false' && q.correctIndices.length !== 1)
        reject(
          'correctIndices',
          'true_false_correct_index_count',
          'Verdadero/falso requiere exactamente un índice correcto.',
        );
      if (
        q.questionType === 'true_false' &&
        JSON.stringify(q.options) !== '["Verdadero","Falso"]'
      )
        reject(
          'options',
          'true_false_options_order',
          'Las opciones deben ser Verdadero y Falso, exactamente en ese orden.',
        );
    }
  });

export const examAnswerSchema = z
  .union([
    z
      .object({
        selectedIndices: z
          .array(z.number().int().min(0).max(7))
          .min(1)
          .max(8)
          .refine((a) => new Set(a).size === a.length),
      })
      .strict(),
    z.object({ value: z.boolean() }).strict(),
    z.object({ text: z.string().trim().min(1).max(8000) }).strict(),
  ])
  .nullable();
export const examSaveSchema = z
  .object({
    answer: examAnswerSchema,
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
export const examReviewSchema = z
  .object({
    isCorrect: z.boolean(),
    feedback: z.string().trim().min(1).max(4000),
    expectedRevision: z.number().int().nonnegative(),
    suggestionId: z.uuid().optional(),
  })
  .strict();
export const examSuggestionSchema = z
  .object({
    suggestedCorrect: z.boolean(),
    reason: z.string().trim().min(1).max(4000),
  })
  .strict();
export const examReviewMaterialSchema = z.object({
  submissionId: z.uuid(),
  revision: z.number().int().nonnegative(),
  question: z.string().min(1).max(2000),
  answer: z.string().min(1).max(8000),
  referenceAnswer: z.string().min(1).max(8000),
  rubric: z.string().min(1).max(8000),
});
export const examQuestionViewSchema = z.object({
  id: z.uuid(),
  submissionId: z.uuid(),
  ordinal: z.number().int().positive(),
  questionType: z.enum([
    'single_choice',
    'multiple_choice',
    'true_false',
    'open_text',
  ]),
  question: z.string(),
  options: z.array(z.string()),
  durationSeconds: z.number().int().positive(),
  response: examAnswerSchema,
  revision: z.number().int().nonnegative(),
  isCorrect: z.boolean().nullable(),
  reviewedBy: z.uuid().nullable(),
  reviewedAt: z.string().nullable(),
  correctIndices: z.array(z.number().int()).optional(),
  explanation: z.string().optional(),
  feedback: z.string().nullable().optional(),
  referenceAnswer: z.string().optional(),
  rubric: z.string().optional(),
  suggestions: z
    .array(
      z.object({
        id: z.uuid(),
        answerRevision: z.number().int(),
        suggestion: examSuggestionSchema,
      }),
    )
    .optional(),
});
export const examAttemptSchema = z.object({
  id: z.uuid(),
  documentId: z.uuid(),
  title: z.string(),
  advisorId: z.uuid(),
  status: z.enum(['in_progress', 'pending_review', 'graded']),
  grade: z.number().min(1).max(10).nullable(),
  startedAt: z.string(),
  expiresAt: z.string(),
  submittedAt: z.string().nullable(),
  questions: z.array(examQuestionViewSchema).min(1).max(50),
});
export const examHistorySchema = z
  .array(
    z.object({
      id: z.uuid(),
      advisorId: z.uuid(),
      documentId: z.uuid(),
      title: z.string(),
      status: z.enum(['in_progress', 'pending_review', 'graded']),
      grade: z.number().min(1).max(10).nullable(),
      sequenceNumber: z.number().int().positive().safe(),
      startedAt: z.string(),
      submittedAt: z.string().nullable(),
      isBest: z.boolean(),
    }),
  )
  .max(50);

export type ExamQuestion = z.infer<typeof examQuestionSchema>;
export type ExamSuggestion = z.infer<typeof examSuggestionSchema>;
export type ExamReviewMaterial = z.infer<typeof examReviewMaterialSchema>;

const questionJsonShape = {
  type: 'object',
  additionalProperties: false,
  required: [
    'questionType',
    'question',
    'options',
    'correctIndices',
    'referenceAnswer',
    'rubric',
    'explanation',
    'difficulty',
    'durationSeconds',
    'lessonOrder',
  ],
} satisfies z.core.JSONSchema.JSONSchema;

const questionJsonProperties = {
  question: { type: 'string', minLength: 1, maxLength: 2000 },
  explanation: { type: 'string', minLength: 1, maxLength: 4000 },
  difficulty: { type: 'string', enum: ['basico', 'intermedio', 'critico'] },
  durationSeconds: { type: 'integer', minimum: 15, maximum: 3600 },
  lessonOrder: { type: 'integer', minimum: 1, maximum: 8 },
} satisfies Record<string, z.core.JSONSchema.JSONSchema>;

function questionJsonVariant(
  questionType: ExamQuestion['questionType'],
  minOptions: number,
  maxOptions: number,
  minCorrect: number,
  maxCorrect: number,
) {
  return {
    ...questionJsonShape,
    properties: {
      ...questionJsonProperties,
      questionType: { type: 'string', enum: [questionType] },
      options: {
        type: 'array',
        minItems: minOptions,
        maxItems: maxOptions,
        items: {
          type: 'string',
          minLength: 1,
          maxLength: 500,
          ...(questionType === 'true_false'
            ? { enum: ['Verdadero', 'Falso'] }
            : {}),
        },
      },
      correctIndices: {
        type: 'array',
        minItems: minCorrect,
        maxItems: maxCorrect,
        items: {
          type: 'integer',
          minimum: 0,
          maximum: questionType === 'true_false' ? 1 : 7,
        },
      },
      referenceAnswer: {
        type: 'string',
        minLength: questionType === 'open_text' ? 1 : 0,
        maxLength: 8000,
      },
      rubric: {
        type: 'string',
        minLength: questionType === 'open_text' ? 1 : 0,
        maxLength: 8000,
      },
    },
  } satisfies z.core.JSONSchema.JSONSchema;
}

// anyOf anidado dentro de quizzes.items; no se usa una unión en la raíz.
// Orden V/F, unicidad, rango relativo de índices y texto no vacío tras trim
// siguen comprobándose en Zod/SQL: no dependen de que el modelo los respete.
export const examQuestionJsonSchema = {
  anyOf: [
    questionJsonVariant('single_choice', 2, 8, 1, 1),
    questionJsonVariant('multiple_choice', 2, 8, 2, 8),
    questionJsonVariant('true_false', 2, 2, 1, 1),
    questionJsonVariant('open_text', 0, 0, 0, 0),
  ],
} satisfies z.core.JSONSchema.JSONSchema;
