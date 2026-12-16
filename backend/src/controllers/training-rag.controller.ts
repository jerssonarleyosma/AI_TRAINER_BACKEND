import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import {
  ragDocumentParamsSchema,
  ragQuestionSchema,
} from '../schemas/rag.schema.js';
import type { RagResponder } from '../types/rag.js';
import type { AuthContext } from '../types/session.js';

export class TrainingRagController {
  constructor(private readonly service: RagResponder) {}

  ask: RequestHandler = async (request, response) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    if (!auth) throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida.');
    const { id } = ragDocumentParamsSchema.parse(request.params);
    const { question, history } = ragQuestionSchema.parse(
      response.locals['validated'],
    );
    const data = await this.service.ask(id, question, auth, history);
    response.json({
      success: true,
      data,
      message: 'Consulta del material completada',
    });
  };
}
