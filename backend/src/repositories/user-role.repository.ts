import { z } from 'zod';
import { createUserDataClient } from '../config/supabase.js';
import type { Environment } from '../schemas/env.schema.js';
import { AppError } from '../errors/app-error.js';
import type { UserRoleReader } from '../types/roles.js';

const roleRowsSchema = z.array(
  z.object({
    roles: z.object({ name: z.string().min(1).max(50) }).nullable(),
  }),
);

export class SupabaseUserRoleRepository implements UserRoleReader {
  constructor(
    private readonly config: Environment,
    private readonly fetchImplementation: typeof fetch = globalThis.fetch,
  ) {}

  async getForUser(userId: string, accessToken: string): Promise<string[]> {
    const { data, error } = await createUserDataClient(
      this.config,
      accessToken,
      this.fetchImplementation,
    )
      .from('user_roles')
      .select('roles(name)')
      .eq('user_id', userId)
      .abortSignal(AbortSignal.timeout(6000));

    if (error) {
      throw new AppError(
        503,
        'USER_ROLES_UNAVAILABLE',
        'No se pudieron consultar los roles de la cuenta',
      );
    }

    const parsed = roleRowsSchema.safeParse(data);
    if (!parsed.success) {
      throw new AppError(
        503,
        'USER_ROLES_UNAVAILABLE',
        'No se pudieron consultar los roles de la cuenta',
      );
    }

    return parsed.data.flatMap((row) => (row.roles ? [row.roles.name] : []));
  }
}
