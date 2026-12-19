import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import { CohortsRepository } from '../repositories/cohorts.repository.js';
import type { Environment } from '../schemas/env.schema.js';
import type { AuthContext } from '../types/session.js';

export function requireCohortDocumentAccess(config: Environment): RequestHandler {
  const cohorts = new CohortsRepository(config);

  return async (request, response, next) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    const rawId = request.params['id'];
    const documentId = typeof rawId === 'string' ? rawId : undefined;
    if (!auth || !documentId) {
      next();
      return;
    }

    const access = await cohorts.checkDocumentAccess(auth.accessToken, documentId);
    if (access.allowed) {
      next();
      return;
    }

    if (access.reasonCode === 'PREVIOUS_DAY_INCOMPLETE') {
      const dayLabel = access.blockingDayTitle
        ? `Día ${access.blockingDayNumber} (${access.blockingDayTitle})`
        : `Día ${access.blockingDayNumber}`;
      throw new AppError(
        403,
        'COHORT_PREVIOUS_DAY_INCOMPLETE',
        `Debes completar y aprobar el ${dayLabel} de la ola "${access.cohortName ?? ''}" antes de avanzar.`,
      );
    }

    throw new AppError(
      403,
      'COHORT_FUTURE_DAY_LOCKED',
      `El Día ${access.blockingDayNumber ?? ''} de la ola "${access.cohortName ?? ''}" aún está bloqueado hasta su fecha programada o habilitación por el formador.`,
    );
  };
}
