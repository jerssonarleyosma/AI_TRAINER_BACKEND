import { z } from 'zod';
import {
  examAttemptSchema,
  examHistorySchema,
  examReviewMaterialSchema,
  examReviewSchema,
  examSaveSchema,
  examSuggestionSchema,
  examQuestionSchema,
  examPreviewSchema,
  examCheckpointConfigSchema,
  examCheckpointConfigurationSchema,
  type ExamReviewMaterial,
  type ExamSuggestion,
} from '../schemas/exam.schema.js';
import { AppError } from '../errors/app-error.js';
import type { ExamRepository } from '../repositories/exam.repository.js';

export interface ExamAi {
  suggestOpenAnswer(material: ExamReviewMaterial): Promise<ExamSuggestion>;
}

export class ExamService {
  constructor(
    private readonly repository: ExamRepository,
    private readonly ai: ExamAi,
  ) {}
  assertChatAllowed(token: string) {
    return this.repository.call(
      'training_assert_chat_allowed',
      {},
      token,
      z.null(),
    );
  }

  preview(id: string, token: string) {
    return this.repository.call(
      'training_exam_preview',
      { target_document_id: z.uuid().parse(id) },
      token,
      examPreviewSchema,
    );
  }
  checkpointConfiguration(id: string, token: string) {
    return this.repository.call(
      'training_exam_checkpoint_configuration',
      { target_document_id: z.uuid().parse(id) },
      token,
      examCheckpointConfigurationSchema,
    );
  }
  configureCheckpoint(id: string, body: unknown, token: string) {
    const input = examCheckpointConfigSchema.parse(body);
    return this.repository.call(
      'training_exam_configure_checkpoint',
      {
        target_lesson_id: z.uuid().parse(id),
        duration_seconds: input.durationSeconds,
      },
      token,
      z.null(),
    );
  }

  async start(
    id: string,
    token: string,
    progress?: { completedLessons?: number; totalLessons?: number },
  ) {
    if (
      progress?.completedLessons !== undefined &&
      progress?.totalLessons !== undefined &&
      progress.completedLessons < progress.totalLessons
    ) {
      throw new AppError(
        409,
        'LESSONS_INCOMPLETE',
        'Debes revisar todas las lecciones del curso antes de presentar el examen.',
      );
    }
    const attempt = await this.repository.call(
      'training_exam_start',
      { target_document_id: z.uuid().parse(id) },
      token,
      z.uuid(),
    );
    return this.get(attempt, token);
  }
  get(id: string, token: string) {
    return this.repository.call(
      'training_exam_get',
      { target_attempt_id: z.uuid().parse(id) },
      token,
      examAttemptSchema,
    );
  }
  list(before: number | undefined, token: string) {
    return this.repository.call(
      'training_exam_list',
      { before_sequence: before ?? null },
      token,
      examHistorySchema,
    );
  }
  save(id: string, question: string, body: unknown, token: string) {
    const input = examSaveSchema.parse(body);
    return this.repository.call(
      'training_exam_save',
      {
        target_attempt_id: z.uuid().parse(id),
        target_question_id: z.uuid().parse(question),
        answer: input.answer,
        expected_revision: input.expectedRevision,
      },
      token,
      z.union([
        z.object({ saved: z.literal(true), revision: z.number().int() }),
        z.object({ saved: z.literal(false), reason: z.literal('EXAM_CLOSED') }),
      ]),
    );
  }
  submit(id: string, token: string) {
    return this.repository.call(
      'training_exam_submit',
      { target_attempt_id: z.uuid().parse(id) },
      token,
      examAttemptSchema,
    );
  }
  review(id: string, body: unknown, token: string) {
    const input = examReviewSchema.parse(body);
    return this.repository.call(
      'training_exam_review',
      {
        target_submission_id: z.uuid().parse(id),
        expected_revision: input.expectedRevision,
        decision: input.isCorrect,
        feedback: input.feedback,
        source_suggestion_id: input.suggestionId ?? null,
      },
      token,
      examAttemptSchema,
    );
  }
  async suggest(id: string, token: string) {
    const material = await this.repository.call(
      'training_exam_review_material',
      { target_submission_id: z.uuid().parse(id) },
      token,
      examReviewMaterialSchema,
    );
    // Solo después de autorizar la revisión en PostgreSQL se hace una llamada de pago.
    const suggestion = examSuggestionSchema.parse(
      await this.ai.suggestOpenAnswer(material),
    );
    const suggestionId = await this.repository.call(
      'training_exam_store_suggestion',
      {
        target_submission_id: id,
        expected_revision: material.revision,
        suggestion,
      },
      token,
      z.uuid(),
    );
    // NO se llama a training_exam_review ni se envía decision.
    return { suggestionId, suggestion, answerRevision: material.revision };
  }
  configure(id: string, body: unknown, token: string) {
    return this.repository.call(
      'training_exam_configure_question',
      {
        target_quiz_id: z.uuid().parse(id),
        definition: examQuestionSchema.parse(body),
      },
      token,
      z.null(),
    );
  }
}
