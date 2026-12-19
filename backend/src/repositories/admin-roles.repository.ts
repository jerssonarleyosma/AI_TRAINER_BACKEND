import { z } from 'zod';
import {
  createAdminSupabaseClient,
  createUserDataClient,
} from '../config/supabase.js';
import { AppError } from '../errors/app-error.js';
import type { Environment } from '../schemas/env.schema.js';
import {
  adminRoles,
  type AdminRole,
  type AdminRoleCount,
  type AdminRoleDirectoryReader,
  type AdminRoleUser,
  type CreateAdminUserInput,
} from '../types/admin-directory.js';

const roleCountRowsSchema = z.array(
  z.object({
    role_name: z.enum(adminRoles),
    user_count: z.number().int().nonnegative(),
  }),
);

const userRowsSchema = z.array(
  z.object({
    user_id: z.uuid(),
    first_name: z.string().nullable(),
    last_name: z.string().nullable(),
    avatar_url: z.string().nullable(),
  }),
);

function directoryFailure() {
  return new AppError(
    503,
    'ADMIN_DIRECTORY_UNAVAILABLE',
    'No se pudo consultar el directorio de usuarios.',
  );
}

function safeAvatarUrl(value: string | null): string | null {
  if (value === null) return null;
  const parsed = z.url().safeParse(value);
  if (!parsed.success || new URL(parsed.data).protocol !== 'https:')
    return null;
  return parsed.data;
}

export class SupabaseAdminRolesRepository implements AdminRoleDirectoryReader {
  constructor(
    private readonly config: Environment,
    private readonly fetchImplementation: typeof fetch = globalThis.fetch,
  ) {}

  async getRoleCounts(accessToken: string): Promise<AdminRoleCount[]> {
    const response = await createUserDataClient(
      this.config,
      accessToken,
      this.fetchImplementation,
    )
      .rpc('admin_role_user_counts')
      .abortSignal(AbortSignal.timeout(6000));
    const rows = roleCountRowsSchema.safeParse(response.data);
    if (response.error || !rows.success) throw directoryFailure();

    const counts: Record<AdminRole, number> = {
      admin: 0,
      gerente: 0,
      formador: 0,
      asesor: 0,
      staff: 0,
    };
    for (const row of rows.data) counts[row.role_name] = row.user_count;
    return adminRoles.map((role) => ({ role, userCount: counts[role] }));
  }

  async getUsersForRole(
    role: AdminRole,
    accessToken: string,
  ): Promise<AdminRoleUser[]> {
    const response = await createUserDataClient(
      this.config,
      accessToken,
      this.fetchImplementation,
    )
      .rpc('admin_role_users', { target_role: role })
      .abortSignal(AbortSignal.timeout(6000));
    const rows = userRowsSchema.safeParse(response.data);
    if (response.error || !rows.success) throw directoryFailure();

    return rows.data.map((row) => ({
      id: row.user_id,
      firstName: row.first_name,
      lastName: row.last_name,
      avatarUrl: safeAvatarUrl(row.avatar_url),
    }));
  }

  async setUserRole(
    userId: string,
    role: AdminRole,
    accessToken: string,
  ): Promise<void> {
    const response = await createUserDataClient(
      this.config,
      accessToken,
      this.fetchImplementation,
    )
      .rpc('admin_set_user_role', {
        target_user_id: userId,
        target_role: role,
      })
      .abortSignal(AbortSignal.timeout(6000));
    if (response.error) {
      throw new AppError(
        400,
        'ADMIN_ROLE_UPDATE_FAILED',
        response.error.message || 'No se pudo actualizar el rol del usuario.',
      );
    }
  }

  async createUser(
    input: CreateAdminUserInput,
    accessToken: string,
  ): Promise<AdminRoleUser> {
    if (!this.config.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
      throw new AppError(
        503,
        'ADMIN_CREATE_UNAVAILABLE',
        'Falta configurar SUPABASE_SERVICE_ROLE_KEY en el backend.',
      );
    }

    const adminClient = createAdminSupabaseClient(
      this.config,
      this.fetchImplementation,
    );
    const { data, error } = await adminClient.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: {
        given_name: input.firstName,
        family_name: input.lastName,
      },
    });
    if (error || !data.user) {
      const msg = error?.message ?? 'No se pudo crear el usuario.';
      const status = msg.toLowerCase().includes('already') ? 409 : 400;
      throw new AppError(status, 'ADMIN_USER_CREATE_FAILED', msg);
    }

    await this.setUserRole(data.user.id, input.role, accessToken);
    return {
      id: data.user.id,
      firstName: input.firstName,
      lastName: input.lastName,
      avatarUrl: null,
    };
  }

  async deleteUser(userId: string): Promise<void> {
    if (!this.config.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
      throw new AppError(
        503,
        'ADMIN_DELETE_UNAVAILABLE',
        'Falta configurar SUPABASE_SERVICE_ROLE_KEY en el backend.',
      );
    }
    const adminClient = createAdminSupabaseClient(
      this.config,
      this.fetchImplementation,
    );
    const { error } = await adminClient.auth.admin.deleteUser(userId);
    if (error) {
      throw new AppError(
        400,
        'ADMIN_USER_DELETE_FAILED',
        error.message || 'No se pudo eliminar el usuario.',
      );
    }
  }
}
