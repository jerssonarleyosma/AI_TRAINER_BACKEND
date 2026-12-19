import { z } from 'zod';

export const MAX_TRAINING_FILE_SIZE = 25 * 1024 * 1024;

export const trainingMimeTypeSchema = z.enum([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
]);

const extensionMimeTypes: Record<string, string[]> = {
  pdf: ['application/pdf'],
  docx: [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  txt: ['text/plain'],
  md: ['text/markdown', 'text/plain'],
};

function isSafeFileName(value: string): boolean {
  return (
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.split('').some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  );
}

export const documentAudienceSchema = z.enum(['training', 'staff', 'all']);

export const createUploadSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).optional(),
    campaign: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u),
    audience: documentAudienceSchema.optional().default('training'),
    fileName: z.string().trim().min(1).max(255).refine(isSafeFileName),
    mimeType: trainingMimeTypeSchema,
    fileSize: z.number().int().min(1).max(MAX_TRAINING_FILE_SIZE),
  })
  .strict()
  .superRefine((value, context) => {
    const extension = value.fileName.split('.').pop()?.toLowerCase() ?? '';
    if (!extensionMimeTypes[extension]?.includes(value.mimeType)) {
      context.addIssue({
        code: 'custom',
        path: ['mimeType'],
        message: 'El tipo de archivo no coincide con su extensión.',
      });
    }
  });

export const emptyObjectSchema = z.object({}).strict();

export const updateAudienceSchema = z
  .object({
    audience: documentAudienceSchema,
  })
  .strict();

export const trainingAssignmentSchema = z
  .object({
    advisorId: z.uuid(),
    documentId: z.uuid(),
  })
  .strict();

export const lessonUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(4000),
    mentorScript: z.string().trim().min(1).max(20000),
    keyPoints: z.array(z.string().trim().min(1).max(1000)).min(1).max(20),
    criticalErrors: z.array(z.string().trim().min(1).max(1000)).max(20),
    checkpointQuestion: z
      .object({
        question: z.string().trim().min(1).max(2000),
        options: z.array(z.string().trim().min(1).max(500)).min(2).max(6),
        correctIndex: z.number().int().min(0).max(5),
        expectedAnswer: z.string().trim().min(1).max(2000),
        feedback: z.string().trim().min(1).max(2000),
      })
      .strict(),
    estimatedMinutes: z.number().int().min(1).max(180),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      value.checkpointQuestion.correctIndex >=
      value.checkpointQuestion.options.length
    ) {
      context.addIssue({
        code: 'custom',
        path: ['checkpointQuestion', 'correctIndex'],
        message: 'La respuesta correcta debe coincidir con una opción.',
      });
    }
  });

export const quizSubmissionSchema = z
  .object({
    selectedIndex: z.number().int().min(0).max(7),
  })
  .strict();

export const quizUpdateSchema = z
  .object({
    question: z.string().trim().min(1).max(2000),
    options: z.array(z.string().trim().min(1).max(500)).min(2).max(8),
    correctIndex: z.number().int().min(0).max(7),
    explanation: z.string().trim().min(1).max(2000),
    difficulty: z.enum(['basico', 'intermedio', 'critico']),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.correctIndex >= value.options.length) {
      context.addIssue({
        code: 'custom',
        path: ['correctIndex'],
        message: 'La respuesta correcta debe coincidir con una opción.',
      });
    }
  });

export const trainingDocumentSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  campaign: z.string(),
  fileName: z.string(),
  mimeType: trainingMimeTypeSchema,
  fileSize: z.number().int(),
  status: z.enum(['uploaded', 'processing', 'ready', 'published', 'error']),
  audience: documentAudienceSchema.default('training'),
  errorMessage: z.string().nullable(),
  createdBy: z.uuid(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

export const lessonSchema = z.object({
  id: z.uuid(),
  lessonOrder: z.number().int().min(1).max(8),
  title: z.string(),
  summary: z.string(),
  mentorScript: z.string(),
  keyPoints: z.array(z.string()),
  criticalErrors: z.array(z.string()),
  checkpointQuestion: z.object({
    question: z.string(),
    options: z.array(z.string()),
    correctIndex: z.number().int().optional(),
    expectedAnswer: z.string().optional(),
    feedback: z.string().optional(),
  }),
  estimatedMinutes: z.number().int(),
  createdAt: z.iso.datetime({ offset: true }),
});

export const quizSchema = z.object({
  id: z.uuid(),
  lessonId: z.uuid().nullable(),
  question: z.string(),
  options: z.array(z.string()),
  correctIndex: z.number().int().optional(),
  explanation: z.string().optional(),
  difficulty: z.enum(['basico', 'intermedio', 'critico']),
  createdAt: z.iso.datetime({ offset: true }),
  questionType: z
    .enum(['single_choice', 'multiple_choice', 'true_false', 'open_text'])
    .optional(),
  durationSeconds: z.number().int().positive().optional(),
  correctIndices: z.array(z.number().int()).optional(),
  referenceAnswer: z.string().optional(),
  rubric: z.string().optional(),
});

export const curriculumSchema = z.object({
  document: trainingDocumentSchema,
  lessons: z.array(lessonSchema),
  quizzes: z.array(quizSchema),
});

export type DocumentAudience = z.infer<typeof documentAudienceSchema>;
export type CreateUploadInput = z.infer<typeof createUploadSchema>;
export type UpdateAudienceInput = z.infer<typeof updateAudienceSchema>;
export type LessonUpdateInput = z.infer<typeof lessonUpdateSchema>;
export type QuizUpdateInput = z.infer<typeof quizUpdateSchema>;
export type QuizSubmissionInput = z.infer<typeof quizSubmissionSchema>;
export type TrainingDocument = z.infer<typeof trainingDocumentSchema>;
export type TrainingLesson = z.infer<typeof lessonSchema>;
export type TrainingQuiz = z.infer<typeof quizSchema>;
export type TrainingCurriculum = z.infer<typeof curriculumSchema>;
