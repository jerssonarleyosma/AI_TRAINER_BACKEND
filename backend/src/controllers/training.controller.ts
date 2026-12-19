import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import { trainingAssignmentSchema } from '../schemas/training.schema.js';
import type {
  CreateUploadInput,
  LessonUpdateInput,
  QuizUpdateInput,
  QuizSubmissionInput,
  UpdateAudienceInput,
} from '../schemas/training.schema.js';
import type { AuthContext } from '../types/session.js';
import type { TrainingIngestionService } from '../services/training-ingestion.service.js';

type TrainingLocals = {
  auth: AuthContext;
  validated: unknown;
  roles?: string[];
};

function documentId(value: string | undefined): string {
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Identificador no válido.');
  }
  return parsed.data;
}

function authContext(response: Parameters<RequestHandler>[1]): AuthContext {
  const auth = response.locals['auth'] as AuthContext | undefined;
  if (!auth) throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida.');
  return auth;
}

export class TrainingController {
  constructor(private readonly service: TrainingIngestionService) { }

  uploadUrl: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (_request, response) => {
    const data = await this.service.createUploadUrl(
      response.locals.validated as CreateUploadInput,
      authContext(response),
    );
    response.status(201).json({
      success: true,
      data,
      message: 'Carga preparada',
    });
  };

  listDocuments: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (_request, response) => {
    const auth = authContext(response);
    const documents = await this.service.listDocuments(auth.accessToken);
    response.json({
      success: true,
      data: { documents },
      message: 'Material formativo',
    });
  };

  assignmentDirectory: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (_request, response) => {
    const assignments = await this.service.getAssignmentDirectory(
      authContext(response).accessToken,
    );
    response.json({
      success: true,
      data: { assignments },
      message: 'Asignaciones de materiales',
    });
  };

  formadorDashboardSummary: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (_request, response) => {
    const summary = await this.service.getFormadorDashboardSummary(
      authContext(response).accessToken,
    );
    response.json({
      success: true,
      data: summary,
      message: 'Resumen de formación',
    });
  };

  asesorDashboardSummary: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (_request, response) => {
    const summary = await this.service.getAsesorDashboardSummary(
      authContext(response).accessToken,
    );
    response.json({
      success: true,
      data: summary,
      message: 'Resumen de asesoría',
    });
  };

  grantDocumentAccess: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (_request, response) => {
    const input = trainingAssignmentSchema.parse(response.locals.validated);
    const auth = authContext(response);
    await this.service.grantDocumentAccess(
      input.advisorId,
      input.documentId,
      auth,
    );
    response.status(201).json({
      success: true,
      data: { assigned: true },
      message: 'Acceso al material asignado',
    });
  };

  revokeDocumentAccess: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (_request, response) => {
    const input = trainingAssignmentSchema.parse(response.locals.validated);
    const auth = authContext(response);
    await this.service.revokeDocumentAccess(
      input.advisorId,
      input.documentId,
      auth.accessToken,
    );
    response.json({
      success: true,
      data: { revoked: true },
      message: 'Acceso al material retirado',
    });
  };

  curriculum: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (request, response) => {
    const auth = authContext(response);
    const roles = response.locals.roles ?? [];
    const isStaffOnly =
      roles.includes('staff') &&
      !roles.includes('admin') &&
      !roles.includes('formador');
    const curriculum = await this.service.getCurriculum(
      documentId(request.params['id']),
      auth.accessToken,
      isStaffOnly,
    );
    response.json({
      success: true,
      data: curriculum,
      message: 'Currículo formativo',
    });
  };

  updateAudience: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (request, response) => {
    const auth = authContext(response);
    const input = response.locals.validated as UpdateAudienceInput;
    const document = await this.service.updateAudience(
      documentId(request.params['id']),
      input.audience,
      auth.accessToken,
    );
    response.json({
      success: true,
      data: { document },
      message: 'Audiencia actualizada',
    });
  };

  process: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (request, response) => {
    const auth = authContext(response);
    const curriculum = await this.service.processDocument(
      documentId(request.params['id']),
      auth.accessToken,
    );
    response.json({
      success: true,
      data: curriculum,
      message: 'Ingesta pedagógica completada',
    });
  };

  publish: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (request, response) => {
    const auth = authContext(response);
    const document = await this.service.publish(
      documentId(request.params['id']),
      auth.accessToken,
    );
    response.json({
      success: true,
      data: { document },
      message: 'Material publicado',
    });
  };

  updateLesson: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (request, response) => {
    const auth = authContext(response);
    await this.service.updateLesson(
      documentId(request.params['id']),
      documentId(request.params['lessonId']),
      response.locals.validated as LessonUpdateInput,
      auth.accessToken,
    );
    response.json({
      success: true,
      data: { updated: true },
      message: 'Lección actualizada',
    });
  };

  updateQuiz: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (request, response) => {
    const auth = authContext(response);
    await this.service.updateQuiz(
      documentId(request.params['id']),
      documentId(request.params['quizId']),
      response.locals.validated as QuizUpdateInput,
      auth.accessToken,
    );
    response.json({
      success: true,
      data: { updated: true },
      message: 'Pregunta actualizada',
    });
  };

  submitQuiz: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (request, response) => {
    const auth = authContext(response);
    const result = await this.service.submitQuiz(
      documentId(request.params['quizId']),
      (response.locals.validated as QuizSubmissionInput).selectedIndex,
      auth.accessToken,
    );
    response.json({
      success: true,
      data: result,
      message: 'Respuesta evaluada',
    });
  };

  submitCheckpoint: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    TrainingLocals
  > = async (request, response) => {
    const auth = authContext(response);
    const result = await this.service.submitCheckpoint(
      documentId(request.params['lessonId']),
      (response.locals.validated as QuizSubmissionInput).selectedIndex,
      auth.accessToken,
    );
    response.json({
      success: true,
      data: result,
      message: 'Pregunta de control evaluada',
    });
  };
}
