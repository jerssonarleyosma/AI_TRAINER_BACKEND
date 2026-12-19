import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import type { UserRoleReader } from '../types/roles.js';
import type { AuthContext } from '../types/session.js';

export type TrainingRole = 'admin' | 'gerente' | 'formador' | 'asesor' | 'staff';

export function requireRole(
  userRoles: UserRoleReader,
  allowedRoles: readonly TrainingRole[],
): RequestHandler {
  if (allowedRoles.length === 0) {
    throw new Error('requireRole necesita al menos un rol permitido.');
  }

  return async (_request, response, next) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    if (!auth) {
      throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida');
    }

    const assignedRoles = await userRoles.getForUser(
      auth.user.id,
      auth.accessToken,
    );
    if (!allowedRoles.some((role) => assignedRoles.includes(role))) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'No tienes permiso para esta operación',
      );
    }
    response.locals['roles'] = assignedRoles;
    next();
  };
}
