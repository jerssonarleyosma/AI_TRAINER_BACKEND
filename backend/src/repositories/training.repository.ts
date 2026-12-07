import { z } from 'zod';
import { createUserDataClient } from '../config/supabase.js';
import { AppError } from '../errors/app-error.js';
import type { Environment } from '../schemas/env.schema.js';
import {
  curriculumSchema,
  trainingDocumentSchema,
  type CreateUploadInput,
  type LessonUpdateInput,
  type QuizUpdateInput,
  type TrainingCurriculum,
  type TrainingDocument,
} from '../schemas/training.schema.js';

const bucketName = 'training-materials';
const documentFields =
  'id,title,description,campaign,storage_path,file_name,mime_type,file_size,status,error_message,created_by,created_at,updated_at';

const databaseDocumentSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  campaign: z.string(),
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
    if (error) throw databaseFailure();
    if (!data) {
      throw new AppError(
        409,
        'TRAINING_DOCUMENT_STATE',
        'El material no está disponible para procesar.',
      );
    }
    const parsed = databaseDocumentSchema.safeParse(data);
    if (!parsed.success) throw databaseFailure();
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
      correct_index: number;
      explanation: string;
      difficulty: 'basico' | 'intermedio' | 'critico';
    }[],
    accessToken: string,
  ): Promise<void> {
    const { error } = await this.client(accessToken).rpc(
      'training_replace_ingestion',
      {
        target_document_id: documentId,
        input_chunks: chunks,
        input_lessons: lessons,
        input_quizzes: quizzes,
      },
    );
    if (error) throw databaseFailure();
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
    if (error || !data) throw databaseFailure();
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

  async getCurriculum(
    documentId: string,
    accessToken: string,
  ): Promise<TrainingCurriculum> {
    const response = await this.client(accessToken).rpc(
      'training_get_curriculum',
      { target_document_id: documentId },
    );
    if (response.error) {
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
    if (!parsed.success) throw databaseFailure();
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
