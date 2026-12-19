import { randomUUID } from 'node:crypto';
import { AppError } from '../errors/app-error.js';
import {
  MAX_TRAINING_FILE_SIZE,
  type CreateUploadInput,
  type DocumentAudience,
  type LessonUpdateInput,
  type QuizUpdateInput,
  type QuizSubmissionInput,
  type TrainingCurriculum,
  type TrainingDocument,
} from '../schemas/training.schema.js';
import type { AuthContext } from '../types/session.js';
import type {
  TrainingAssignmentDirectoryEntry,
  TrainingAsesorDashboardSummary,
  TrainingFormadorDashboardSummary,
} from '../types/training-access.js';
import {
  chunkTrainingText,
  cleanExtractedText,
} from '../utils/training-text.js';
import { extractTrainingText } from '../utils/training-document-extractor.js';
import type { SupabaseTrainingRepository } from '../repositories/training.repository.js';
import type { OpenAiTrainingAiService } from './openai-training-ai.service.js';

function safeCampaignPath(campaign: string): string {
  return (
    campaign
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-|-$/gu, '') || 'campana'
  );
}

function safeFileName(fileName: string): string {
  return fileName
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}._-]/gu, '_')
    .replace(/^\.+/u, '')
    .slice(0, 180);
}

export class TrainingIngestionService {
  constructor(
    private readonly repository: SupabaseTrainingRepository,
    private readonly ai: OpenAiTrainingAiService,
    private readonly examsEnabled = false,
  ) {}

  createUploadUrl(
    input: CreateUploadInput,
    auth: AuthContext,
  ): Promise<{ document: TrainingDocument; signedUrl: string }> {
    if (input.fileSize > MAX_TRAINING_FILE_SIZE) {
      throw new AppError(
        413,
        'TRAINING_FILE_TOO_LARGE',
        'El archivo supera los 25 MB.',
      );
    }
    const storagePath = `${safeCampaignPath(input.campaign)}/${randomUUID()}-${safeFileName(input.fileName)}`;
    return this.repository.createUploadUrl(
      input,
      storagePath,
      auth.user.id,
      auth.accessToken,
    );
  }

  listDocuments(accessToken: string): Promise<TrainingDocument[]> {
    return this.repository.listDocuments(accessToken);
  }

  getAssignmentDirectory(
    accessToken: string,
  ): Promise<TrainingAssignmentDirectoryEntry[]> {
    return this.repository.getAssignmentDirectory(accessToken);
  }

  getFormadorDashboardSummary(
    accessToken: string,
  ): Promise<TrainingFormadorDashboardSummary> {
    return this.repository.getFormadorDashboardSummary(accessToken);
  }

  getAsesorDashboardSummary(
    accessToken: string,
  ): Promise<TrainingAsesorDashboardSummary> {
    return this.repository.getAsesorDashboardSummary(accessToken);
  }

  grantDocumentAccess(
    advisorId: string,
    documentId: string,
    auth: AuthContext,
  ): Promise<void> {
    return this.repository.grantDocumentAccess(
      advisorId,
      documentId,
      auth.user.id,
      auth.accessToken,
    );
  }

  revokeDocumentAccess(
    advisorId: string,
    documentId: string,
    accessToken: string,
  ): Promise<void> {
    return this.repository.revokeDocumentAccess(
      advisorId,
      documentId,
      accessToken,
    );
  }

  getCurriculum(
    documentId: string,
    accessToken: string,
    isStaffOnly = false,
  ): Promise<TrainingCurriculum> {
    return this.repository.getCurriculum(documentId, accessToken, isStaffOnly);
  }

  updateAudience(
    documentId: string,
    audience: DocumentAudience,
    accessToken: string,
  ): Promise<TrainingDocument> {
    return this.repository.updateAudience(documentId, audience, accessToken);
  }

  updateLesson(
    documentId: string,
    lessonId: string,
    input: LessonUpdateInput,
    accessToken: string,
  ): Promise<void> {
    return this.repository.updateLesson(
      documentId,
      lessonId,
      input,
      accessToken,
    );
  }

  updateQuiz(
    documentId: string,
    quizId: string,
    input: QuizUpdateInput,
    accessToken: string,
  ): Promise<void> {
    return this.repository.updateQuiz(documentId, quizId, input, accessToken);
  }

  publish(documentId: string, accessToken: string): Promise<TrainingDocument> {
    return this.repository.publish(documentId, accessToken);
  }

  submitQuiz(
    quizId: string,
    selectedIndex: QuizSubmissionInput['selectedIndex'],
    accessToken: string,
  ) {
    return this.repository.submitQuiz(quizId, selectedIndex, accessToken);
  }

  submitCheckpoint(
    lessonId: string,
    selectedIndex: QuizSubmissionInput['selectedIndex'],
    accessToken: string,
  ) {
    return this.repository.submitCheckpoint(
      lessonId,
      selectedIndex,
      accessToken,
    );
  }

  async processDocument(
    documentId: string,
    accessToken: string,
  ): Promise<TrainingCurriculum> {
    const document = await this.repository.startProcessing(
      documentId,
      accessToken,
    );

    try {
      const file = await this.repository.downloadDocument(
        document.storagePath,
        accessToken,
      );
      if (file.byteLength !== document.fileSize) {
        throw new AppError(
          422,
          'TRAINING_FILE_INVALID',
          'El archivo cargado no coincide con sus datos de origen.',
        );
      }

      const extracted = await extractTrainingText(file, document.mimeType);
      const text = cleanExtractedText(extracted);
      const chunks = chunkTrainingText(text);
      if (chunks.length === 0 || chunks.length > 2000) {
        throw new AppError(
          422,
          'TRAINING_TEXT_UNSUPPORTED',
          'El documento no se puede dividir en fragmentos procesables.',
        );
      }

      const [embeddings, generated] = await Promise.all([
        this.ai.embed(chunks.map((chunk) => chunk.content)),
        this.ai.generateLessons(document.title, text, this.examsEnabled),
      ]);
      if (embeddings.length !== chunks.length) {
        throw new AppError(
          502,
          'AI_PROVIDER_ERROR',
          'No se pudieron generar los embeddings del documento.',
        );
      }

      await this.repository.replaceIngestion(
        document.id,
        chunks.map((chunk, index) => ({
          chunk_index: chunk.chunkIndex,
          section_title: chunk.sectionTitle,
          content: chunk.content,
          embedding: embeddings[index]!,
          metadata: { characterCount: chunk.content.length },
        })),
        generated.lessons.map((lesson) => ({
          lesson_order: lesson.lessonOrder,
          title: lesson.title,
          summary: lesson.summary,
          mentor_script: lesson.mentorScript,
          key_points: lesson.keyPoints,
          critical_errors: lesson.criticalErrors,
          checkpoint_question: lesson.checkpointQuestion,
          estimated_minutes: lesson.estimatedMinutes,
        })),
        generated.quizzes.map((quiz) => ({
          lesson_order: quiz.lessonOrder,
          question: quiz.question,
          options: quiz.options,
          correct_index: quiz.correctIndex,
          explanation: quiz.explanation,
          difficulty: quiz.difficulty,
          ...('questionType' in quiz
            ? {
                question_type: quiz.questionType,
                duration_seconds: quiz.durationSeconds,
                correct_indices: quiz.correctIndices,
                reference_answer: quiz.referenceAnswer,
                rubric: quiz.rubric,
              }
            : {}),
        })),
        accessToken,
        this.examsEnabled,
      );
    } catch (error) {
      try {
        await this.repository.markProcessingError(document.id, accessToken);
      } catch {
        // El repositorio registra el fallo de estado por separado. Nunca ocultar
        // el error original de IA/ingesta con un segundo fallo de actualización.
      }
      if (error instanceof AppError) throw error;
      throw new AppError(
        422,
        'TRAINING_PROCESS_FAILED',
        'No se pudo completar la ingesta del material.',
      );
    }

    return this.repository.getCurriculum(document.id, accessToken);
  }
}
