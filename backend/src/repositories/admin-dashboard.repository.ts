import { z } from 'zod';
import { createUserDataClient } from '../config/supabase.js';
import { AppError } from '../errors/app-error.js';
import type { Environment } from '../schemas/env.schema.js';
import type { AdminDashboardUserCounter } from '../types/admin-summary.js';

export class SupabaseAdminDashboardRepository implements AdminDashboardUserCounter {
  constructor(
    private readonly config: Environment,
    private readonly fetchImplementation: typeof fetch = globalThis.fetch,
  ) {}

  async countUsers(accessToken: string): Promise<number> {
    const response = await createUserDataClient(
      this.config,
      accessToken,
      this.fetchImplementation,
    )
      .rpc('admin_user_count')
      .abortSignal(AbortSignal.timeout(6000));

    const count = z.number().int().nonnegative().safeParse(response.data);
    if (response.error || !count.success) {
      throw new AppError(
        503,
        'ADMIN_DASHBOARD_UNAVAILABLE',
        'No se pudo consultar el resumen administrativo.',
      );
    }

    return count.data;
  }
}
