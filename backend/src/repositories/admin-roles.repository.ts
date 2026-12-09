import { z } from 'zod';
import { createUserDataClient } from '../config/supabase.js';
import { AppError } from '../errors/app-error.js';
import type { Environment } from '../schemas/env.schema.js';
import {
  adminRoles,
  type AdminRole,
  type AdminRoleCount,
  type AdminRoleDirectoryReader,
  type AdminRoleUser,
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
      formador: 0,
      asesor: 0,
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
}
