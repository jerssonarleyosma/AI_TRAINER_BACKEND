import { z } from 'zod';
import { createUserDataClient } from '../config/supabase.js';
import { AppError } from '../errors/app-error.js';
import type { Environment } from '../schemas/env.schema.js';
import { logger, type Logger } from '../utils/logger.js';
import { trainingDatabaseDiagnostic } from '../utils/training-database-diagnostic.js';
import type {
  TrainingAssignmentDirectoryEntry,
  TrainingAsesorDashboardSummary,
  TrainingFormadorDashboardSummary,
} from '../types/training-access.js';
import {
  curriculumSchema,
  trainingDocumentSchema,
  type CreateUploadInput,
  type DocumentAudience,
  type LessonUpdateInput,
  type QuizUpdateInput,
  type TrainingCurriculum,
  type TrainingDocument,
} from '../schemas/training.schema.js';

const bucketName = 'training-materials';
const documentFields =
  'id,title,description,campaign,audience,storage_path,file_name,mime_type,file_size,status,error_message,created_by,created_at,updated_at';

const databaseDocumentSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  campaign: z.string(),
  audience: z.enum(['training', 'staff', 'all']).optional().default('training'),
  storage_path: z.string(),
  file_name: z.string(),
  mime_type: z.string(),
  file_size: z.number().int(),
  status: z.enum(['uploaded', 'processing', 'ready', 'published', 'error']),
  error_message: z.string().nullable(),
  created_by: z.uuid(),
  created_at: z.iso.datetime({ offset: true }),
  updated_at: z.iso.datetime({ offset: true }),
});

const assignmentDirectorySchema = z.array(
  z.object({
    advisor_id: z.uuid(),
    first_name: z.string().nullable(),
    last_name: z.string().nullable(),
    document_id: z.uuid().nullable(),
    document_title: z.string().nullable(),
  }),
);
const formadorDashboardSchema = z.array(
  z.object({
    material_count: z.number().int().nonnegative(),
    advisor_count: z.number().int().nonnegative(),
    quiz_count: z.number().int().nonnegative(),
  }),
);
const asesorDashboardSchema = z.array(
  z.object({
    material_count: z.number().int().nonnegative(),
    pending_quiz_count: z.number().int().nonnegative(),
  }),
);

function storageFailure() {
  return new AppError(
    503,
    'TRAINING_STORAGE_UNAVAILABLE',
    'El almacenamiento formativo no está disponible.',
  );
}

function databaseFailure() {
  return new AppError(
    503,
    'TRAINING_DATABASE_UNAVAILABLE',
    'No se pudo completar la operación de material formativo.',
  );
}

function toDocument(row: unknown): TrainingDocument {
  const parsed = databaseDocumentSchema.safeParse(row);
  if (!parsed.success) throw databaseFailure();
  const value = parsed.data;
  return trainingDocumentSchema.parse({
    id: value.id,
    title: value.title,
    description: value.description,
    campaign: value.campaign,
    fileName: value.file_name,
    mimeType: value.mime_type,
    fileSize: value.file_size,
    status: value.status,
    audience: value.audience,
    errorMessage: value.error_message,
    createdBy: value.created_by,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
  });
}

export class SupabaseTrainingRepository {
  constructor(
    private readonly config: Environment,
    private readonly fetchImplementation: typeof fetch = globalThis.fetch,
    private readonly log: Logger = logger,
  ) {}

  private client(accessToken: string) {
    return createUserDataClient(
      this.config,
      accessToken,
      this.fetchImplementation,
    );
  }

  async createUploadUrl(
    input: CreateUploadInput,
    storagePath: string,
    userId: string,
    accessToken: string,
  ): Promise<{ document: TrainingDocument; signedUrl: string }> {
    const client = this.client(accessToken);
    const { data: signed, error: storageError } = await client.storage
      .from(bucketName)
      .createSignedUploadUrl(storagePath, { upsert: false });
    if (storageError || !signed) throw storageFailure();

    const { data, error } = await client
      .from('training_documents')
      .insert({
        title: input.title,
        description: input.description ?? null,
        campaign: input.campaign,
        audience: input.audience ?? 'training',
        storage_path: storagePath,
        file_name: input.fileName,
        mime_type: input.mimeType,
        file_size: input.fileSize,
        status: 'uploaded',
        created_by: userId,
      })
      .select(documentFields)
      .single();
    if (error || !data) throw databaseFailure();

    return {
      document: toDocument(data),
      signedUrl: new URL(signed.signedUrl, this.config.SUPABASE_URL).toString(),
    };
  }

  async listDocuments(accessToken: string): Promise<TrainingDocument[]> {
    const { data, error } = await this.client(accessToken)
      .from('training_documents')
      .select(documentFields)
      .order('created_at', { ascending: false });
    if (error || !data) throw databaseFailure();
    const parsed = z.array(databaseDocumentSchema).safeParse(data);
    if (!parsed.success) throw databaseFailure();
    return parsed.data.map(toDocument);
  }

  async getAssignmentDirectory(
    accessToken: string,
  ): Promise<TrainingAssignmentDirectoryEntry[]> {
    const response = await this.client(accessToken)
      .rpc('training_formador_assignment_directory')
      .abortSignal(AbortSignal.timeout(6000));
    const rows = assignmentDirectorySchema.safeParse(response.data);
    if (response.error || !rows.success) throw databaseFailure();

    return rows.data.map((row) => ({
      advisorId: row.advisor_id,
      firstName: row.first_name,
      lastName: row.last_name,
      documentId: row.document_id,
      documentTitle: row.document_title,
    }));
  }

  async getFormadorDashboardSummary(
    accessToken: string,
  ): Promise<TrainingFormadorDashboardSummary> {
    const response = await this.client(accessToken)
      .rpc('training_formador_dashboard_summary')
      .abortSignal(AbortSignal.timeout(6000));
    const rows = formadorDashboardSchema.safeParse(response.data);
    if (response.error || !rows.success || rows.data.length !== 1) {
      throw databaseFailure();
    }
    const row = rows.data[0]!;
    return {
      materialCount: row.material_count,
      advisorCount: row.advisor_count,
      quizCount: row.quiz_count,
    };
  }

  async getAsesorDashboardSummary(
    accessToken: string,
  ): Promise<TrainingAsesorDashboardSummary> {
    const response = await this.client(accessToken)
      .rpc('training_asesor_dashboard_summary')
      .abortSignal(AbortSignal.timeout(6000));
    const rows = asesorDashboardSchema.safeParse(response.data);
    if (response.error || !rows.success || rows.data.length !== 1) {
      throw databaseFailure();
    }
    const row = rows.data[0]!;
    return {
      materialCount: row.material_count,
      pendingQuizCount: row.pending_quiz_count,
    };
  }

  async grantDocumentAccess(
    advisorId: string,
    documentId: string,
    userId: string,
    accessToken: string,
  ): Promise<void> {
    const { error } = await this.client(accessToken)
      .from('training_document_assignments')
      .insert({
        advisor_id: advisorId,
        document_id: documentId,
        assigned_by: userId,
      });
    if (error && error.code === '23505') return;
    if (error?.code === '42501') {
      throw new AppError(
        403,
        'FORBIDDEN',
        'No tienes permiso para asignar este material.',
      );
    }
    if (error?.code === '23503' || error?.code === '23514') {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'El asesor o material no está disponible para asignación.',
      );
    }
    if (error) throw databaseFailure();
  }

  async revokeDocumentAccess(
    advisorId: string,
    documentId: string,
    accessToken: string,
  ): Promise<void> {
    const { error } = await this.client(accessToken)
      .from('training_document_assignments')
      .delete()
      .eq('advisor_id', advisorId)
      .eq('document_id', documentId);
    if (error?.code === '42501') {
      throw new AppError(
        403,
        'FORBIDDEN',
        'No tienes permiso para retirar este acceso.',
      );
    }
    if (error) throw databaseFailure();
  }

  async getDocument(
    documentId: string,
    accessToken: string,
  ): Promise<TrainingDocument> {
    const { data, error } = await this.client(accessToken)
      .from('training_documents')
      .select(documentFields)
      .eq('id', documentId)
      .maybeSingle();
    if (error) throw databaseFailure();
    if (!data) {
      throw new AppError(
        404,
        'TRAINING_DOCUMENT_NOT_FOUND',
        'No se encontró el material formativo.',
      );
    }
    return toDocument(data);
  }

  async startProcessing(
    documentId: string,
    accessToken: string,
  ): Promise<TrainingDocument & { storagePath: string }> {
    const { data, error } = await this.client(accessToken)
      .from('training_documents')
      .update({ status: 'processing', error_message: null })
      .eq('id', documentId)
      .in('status', ['uploaded', 'error'])
      .select(documentFields)
      .maybeSingle();
    if (error) {
      this.log.error({
        event: 'training_database_failed',
        trainingDatabaseStage: 'start_processing',
        ...trainingDatabaseDiagnostic(error),
      });
      throw databaseFailure();
    }
    if (!data) {
      throw new AppError(
        409,
        'TRAINING_DOCUMENT_STATE',
        'El material no está disponible para procesar.',
      );
    }
    const parsed = databaseDocumentSchema.safeParse(data);
    if (!parsed.success) {
      this.log.error({
        event: 'training_database_failed',
        trainingDatabaseStage: 'processing_validation',
      });
      throw databaseFailure();
    }
    return {
      ...toDocument(parsed.data),
      storagePath: parsed.data.storage_path,
    };
  }

  async downloadDocument(
    storagePath: string,
    accessToken: string,
  ): Promise<Buffer> {
    const { data, error } = await this.client(accessToken)
      .storage.from(bucketName)
      .download(storagePath);
    if (error || !data) {
      throw new AppError(
        422,
        'TRAINING_FILE_UNAVAILABLE',
        'No se encontró el archivo cargado en Storage.',
      );
    }
    return Buffer.from(await data.arrayBuffer());
  }

  async replaceIngestion(
    documentId: string,
    chunks: {
      chunk_index: number;
      section_title: string;
      content: string;
      embedding: number[];
      metadata: Record<string, unknown>;
    }[],
    lessons: {
      lesson_order: number;
      title: string;
      summary: string;
      mentor_script: string;
      key_points: string[];
      critical_errors: string[];
      checkpoint_question: {
        question: string;
        options: string[];
        correctIndex: number;
        expectedAnswer: string;
        feedback: string;
      };
      estimated_minutes: number;
    }[],
    quizzes: {
      lesson_order: number;
      question: string;
      options: string[];
      correct_index: number | null;
      explanation: string;
      difficulty: 'basico' | 'intermedio' | 'critico';
      question_type?: string;
      duration_seconds?: number;
      correct_indices?: number[];
      reference_answer?: string;
      rubric?: string;
    }[],
    accessToken: string,
    examMode = false,
  ): Promise<void> {
    const rpc = examMode
      ? 'training_replace_ingestion_v2'
      : 'training_replace_ingestion';
    const { error } = await this.client(accessToken).rpc(rpc, {
      target_document_id: documentId,
      input_chunks: chunks,
      input_lessons: lessons,
      input_quizzes: quizzes,
    });
    if (error) {
      const diagnostic = trainingDatabaseDiagnostic(error);
      this.log.error({
        event: 'training_database_failed',
        trainingDatabaseStage: 'replace_ingestion',
        trainingRpc: rpc,
        examMode,
        ...diagnostic,
      });
      if (
        error.code === 'P0001' &&
        diagnostic.trainingDatabaseReason === 'FINAL_EXAM_REQUIRED'
      ) {
        throw new AppError(
          409,
          'FINAL_EXAM_REQUIRED',
          'Este material requiere la ingesta de exámenes. Revisa EXAMS_ENABLED en este backend.',
        );
      }
      if (
        error.code === 'P0001' &&
        diagnostic.trainingDatabaseReason === 'EXAMS_DISABLED'
      ) {
        throw new AppError(
          503,
          'EXAMS_NOT_READY',
          'Los exámenes no están habilitados en la base de datos.',
        );
      }
      throw databaseFailure();
    }
  }

  async markProcessingError(
    documentId: string,
    accessToken: string,
  ): Promise<void> {
    const { data, error } = await this.client(accessToken)
      .from('training_documents')
      .update({
        status: 'error',
        error_message:
          'No se pudo procesar el material. Revisa el archivo e inténtalo de nuevo.',
      })
      .eq('id', documentId)
      .eq('status', 'processing')
      .select('id')
      .maybeSingle();
    if (error || !data) {
      this.log.error({
        event: 'training_database_failed',
        trainingDatabaseStage: 'mark_processing_error',
        ...trainingDatabaseDiagnostic(error),
      });
      throw databaseFailure();
    }
  }

  async publish(
    documentId: string,
    accessToken: string,
  ): Promise<TrainingDocument> {
    const { data, error } = await this.client(accessToken)
      .from('training_documents')
      .update({ status: 'published', error_message: null })
      .eq('id', documentId)
      .eq('status', 'ready')
      .select(documentFields)
      .maybeSingle();
    if (error) throw databaseFailure();
    if (!data) {
      throw new AppError(
        409,
        'TRAINING_DOCUMENT_NOT_READY',
        'Solo se puede publicar material listo para revisión.',
      );
    }
    return toDocument(data);
  }

  async updateAudience(
    documentId: string,
    audience: DocumentAudience,
    accessToken: string,
  ): Promise<TrainingDocument> {
    const { data, error } = await this.client(accessToken)
      .from('training_documents')
      .update({ audience })
      .eq('id', documentId)
      .select(documentFields)
      .maybeSingle();
    if (error) throw databaseFailure();
    if (!data) {
      throw new AppError(
        404,
        'TRAINING_DOCUMENT_NOT_FOUND',
        'No se encontró el material formativo.',
      );
    }
    return toDocument(data);
  }

  async getCurriculum(
    documentId: string,
    accessToken: string,
    isStaffOnly = false,
  ): Promise<TrainingCurriculum> {
    const response = await this.client(accessToken).rpc(
      isStaffOnly ? 'staff_get_curriculum' : 'training_get_curriculum',
      { target_document_id: documentId },
    );
    if (response.error) {
      this.log.error({
        event: 'training_database_failed',
        trainingDatabaseStage: 'get_curriculum',
        ...trainingDatabaseDiagnostic(response.error),
      });
      if (response.error.message === 'EXAM_IN_PROGRESS') {
        throw new AppError(
          409,
          'EXAM_IN_PROGRESS',
          'El material no está disponible durante el examen.',
        );
      }
      if (response.error.code === 'P0002') {
        throw new AppError(
          404,
          'TRAINING_DOCUMENT_NOT_FOUND',
          'No se encontró el material formativo.',
        );
      }
      throw databaseFailure();
    }
    const parsed = curriculumSchema.safeParse(response.data);
    if (!parsed.success) {
      this.log.error({
        event: 'training_database_failed',
        trainingDatabaseStage: 'curriculum_validation',
      });
      throw databaseFailure();
    }
    return parsed.data;
  }

  async updateLesson(
    documentId: string,
    lessonId: string,
    input: LessonUpdateInput,
    accessToken: string,
  ): Promise<void> {
    const { data, error } = await this.client(accessToken)
      .from('training_lessons')
      .update({
        title: input.title,
        summary: input.summary,
        mentor_script: input.mentorScript,
        key_points: input.keyPoints,
        critical_errors: input.criticalErrors,
        checkpoint_question: {
          question: input.checkpointQuestion.question,
          options: input.checkpointQuestion.options,
          correctIndex: input.checkpointQuestion.correctIndex,
          expectedAnswer: input.checkpointQuestion.expectedAnswer,
          feedback: input.checkpointQuestion.feedback,
        },
        estimated_minutes: input.estimatedMinutes,
      })
      .eq('id', lessonId)
      .eq('document_id', documentId)
      .select('id')
      .maybeSingle();
    if (error) throw databaseFailure();
    if (!data) {
      throw new AppError(
        404,
        'TRAINING_LESSON_NOT_FOUND',
        'No se encontró la lección.',
      );
    }
  }

  async submitQuiz(
    quizId: string,
    selectedIndex: number,
    accessToken: string,
  ): Promise<{
    isCorrect: boolean;
    correctIndex: number;
    explanation: string;
  }> {
    const response = await this.client(accessToken).rpc(
      'training_submit_quiz',
      { target_quiz_id: quizId, selected_index: selectedIndex },
    );
    if (response.error) {
      if (response.error.code === 'P0002') {
        throw new AppError(
          404,
          'TRAINING_QUIZ_NOT_FOUND',
          'No se encontró la pregunta.',
        );
      }
      if (response.error.code === '22023') {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'La respuesta no es válida.',
        );
      }
      throw databaseFailure();
    }
    const result = z
      .object({
        is_correct: z.boolean(),
        correct_index: z.number().int(),
        explanation: z.string(),
      })
      .safeParse(response.data);
    if (!result.success) throw databaseFailure();
    return {
      isCorrect: result.data.is_correct,
      correctIndex: result.data.correct_index,
      explanation: result.data.explanation,
    };
  }

  async updateQuiz(
    documentId: string,
    quizId: string,
    input: QuizUpdateInput,
    accessToken: string,
  ): Promise<void> {
    const { data, error } = await this.client(accessToken)
      .from('training_quizzes')
      .update({
        question: input.question,
        options: input.options,
        correct_index: input.correctIndex,
        explanation: input.explanation,
        difficulty: input.difficulty,
      })
      .eq('id', quizId)
      .eq('document_id', documentId)
      .select('id')
      .maybeSingle();
    if (error) throw databaseFailure();
    if (!data) {
      throw new AppError(
        404,
        'TRAINING_QUIZ_NOT_FOUND',
        'No se encontró la pregunta.',
      );
    }
  }

  async submitCheckpoint(
    lessonId: string,
    selectedIndex: number,
    accessToken: string,
  ): Promise<{
    isCorrect: boolean;
    correctIndex: number;
    expectedAnswer: string;
    feedback: string;
  }> {
    const response = await this.client(accessToken).rpc(
      'training_submit_checkpoint',
      { target_lesson_id: lessonId, selected_index: selectedIndex },
    );
    if (response.error) {
      if (response.error.message === 'EXAM_IN_PROGRESS')
        throw new AppError(
          409,
          'EXAM_IN_PROGRESS',
          'Consulta bloqueada durante el examen.',
        );
      if (response.error.code === 'P0002') {
        throw new AppError(
          404,
          'TRAINING_LESSON_NOT_FOUND',
          'No se encontró la lección.',
        );
      }
      if (response.error.code === '22023') {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'La respuesta no es válida.',
        );
      }
      throw databaseFailure();
    }
    const result = z
      .object({
        is_correct: z.boolean(),
        correct_index: z.number().int(),
        expected_answer: z.string(),
        feedback: z.string(),
      })
      .safeParse(response.data);
    if (!result.success) throw databaseFailure();
    return {
      isCorrect: result.data.is_correct,
      correctIndex: result.data.correct_index,
      expectedAnswer: result.data.expected_answer,
      feedback: result.data.feedback,
    };
  }
}
