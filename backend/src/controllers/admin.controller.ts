import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error.js';
import type { AdminDashboardSummaryReader } from '../types/admin-summary.js';
import type { AuthContext } from '../types/session.js';
import type {
  AdminRole,
  AdminRoleDirectoryReader,
  CreateAdminUserInput,
} from '../types/admin-directory.js';

export class AdminController {
  constructor(
    private readonly dashboard: AdminDashboardSummaryReader,
    private readonly directory: AdminRoleDirectoryReader,
  ) {}

  summary: RequestHandler = async (_request, response) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    if (!auth) {
      throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida.');
    }

    const range = response.locals['validated'] as
      { start: string; end: string } | undefined;
    if (!range) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Rango de fecha no válido.');
    }

    const summary = await this.dashboard.getSummary(
      auth.accessToken,
      new Date(range.start),
      new Date(range.end),
    );
    response.json({
      success: true,
      data: summary,
      message: 'Resumen administrativo',
    });
  };

  roleCounts: RequestHandler = async (_request, response) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    if (!auth) {
      throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida.');
    }

    const roles = await this.directory.getRoleCounts(auth.accessToken);
    response.json({
      success: true,
      data: { roles },
      message: 'Roles y cantidad de usuarios',
    });
  };

  roleUsers: RequestHandler = async (_request, response) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    if (!auth) {
      throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida.');
    }

    const params = response.locals['validated'] as
      { role: AdminRole } | undefined;
    if (!params) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Rol no válido.');
    }

    const users = await this.directory.getUsersForRole(
      params.role,
      auth.accessToken,
    );
    response.json({
      success: true,
      data: { users },
      message: 'Usuarios del rol',
    });
  };

  createUser: RequestHandler = async (request, response) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    if (!auth) {
      throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida.');
    }

    const input = request.body as CreateAdminUserInput;
    const user = await this.directory.createUser(input, auth.accessToken);
    response.status(201).json({
      success: true,
      data: { user },
      message: 'Usuario creado correctamente',
    });
  };

  updateUserRole: RequestHandler = async (request, response) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    if (!auth) {
      throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida.');
    }

    const userId = String(request.params['id'] ?? '');
    const { role } = request.body as { role: AdminRole };
    await this.directory.setUserRole(userId, role, auth.accessToken);
    response.json({
      success: true,
      data: { updated: true },
      message: 'Rol actualizado correctamente',
    });
  };

  deleteUser: RequestHandler = async (request, response) => {
    const auth = response.locals['auth'] as AuthContext | undefined;
    if (!auth) {
      throw new AppError(401, 'SESSION_INVALID', 'Sesión no válida.');
    }

    const userId = String(request.params['id'] ?? '');
    if (userId === auth.user.id) {
      throw new AppError(
        400,
        'CANNOT_DELETE_SELF',
        'No puedes eliminar tu propia cuenta de administrador.',
      );
    }

    await this.directory.deleteUser(userId);
    response.json({
      success: true,
      data: { deleted: true },
      message: 'Usuario eliminado correctamente',
    });
  };
}
