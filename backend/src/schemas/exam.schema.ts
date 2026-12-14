import { z } from 'zod';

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
    let valid: boolean;
    if (q.questionType === 'open_text') {
      valid =
        q.options.length === 0 &&
        q.correctIndices.length === 0 &&
        q.referenceAnswer.length > 0 &&
        q.rubric.length > 0;
    } else {
      valid =
        q.options.length >= 2 &&
        q.correctIndices.length > 0 &&
        new Set(q.correctIndices).size === q.correctIndices.length &&
        q.correctIndices.every((i) => i < q.options.length);
      valid &&=
        q.questionType === 'multiple_choice'
          ? q.correctIndices.length >= 2
          : q.correctIndices.length === 1;
      if (q.questionType === 'true_false') {
        valid &&= JSON.stringify(q.options) === '["Verdadero","Falso"]';
      }
    }
    if (!valid)
      ctx.addIssue({
        code: 'custom',
        message: 'Solución no válida para el tipo de pregunta.',
      });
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

export const examQuestionJsonSchema = {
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
  properties: {
    questionType: {
      type: 'string',
      enum: ['single_choice', 'multiple_choice', 'true_false', 'open_text'],
    },
    question: { type: 'string' },
    options: { type: 'array', items: { type: 'string' } },
    correctIndices: { type: 'array', items: { type: 'integer' } },
    referenceAnswer: { type: 'string' },
    rubric: { type: 'string' },
    explanation: { type: 'string' },
    difficulty: { type: 'string', enum: ['basico', 'intermedio', 'critico'] },
    durationSeconds: { type: 'integer' },
    lessonOrder: { type: 'integer' },
  },
} as const;
