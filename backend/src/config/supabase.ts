import { createClient } from '@supabase/supabase-js';
import type { Environment } from '../schemas/env.schema.js';

type SupabaseConfig = Pick<
  Environment,
  'SUPABASE_URL' | 'SUPABASE_PUBLISHABLE_KEY' | 'SUPABASE_SERVICE_ROLE_KEY'
>;

function clientOptions(fetchImplementation: typeof fetch) {
  return {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      flowType: 'pkce' as const,
    },
    global: { fetch: fetchImplementation },
  };
}

/** Crear dentro del caso de uso, nunca compartir un cliente con sesión. */
export function createPublicSupabaseClient(
  config: SupabaseConfig,
  fetchImplementation: typeof fetch = globalThis.fetch,
) {
  return createClient(
    config.SUPABASE_URL,
    config.SUPABASE_PUBLISHABLE_KEY,
    clientOptions(fetchImplementation),
  );
}

/**
 * Solo para acceso a datos con un JWT previamente validado por autenticación.
 * No valida tokens ni inicia sesiones. Supabase verifica el JWT y aplica RLS.
 */
export function createUserDataClient(
  config: SupabaseConfig,
  verifiedAccessToken: string,
  fetchImplementation: typeof fetch = globalThis.fetch,
) {
  if (!verifiedAccessToken.trim()) {
    throw new Error('Se requiere un access token para el contexto de usuario.');
  }
  return createClient(config.SUPABASE_URL, config.SUPABASE_PUBLISHABLE_KEY, {
    ...clientOptions(fetchImplementation),
    accessToken: () => Promise.resolve(verifiedAccessToken),
  });
}

export function createAdminSupabaseClient(
  config: SupabaseConfig,
  fetchImplementation: typeof fetch = globalThis.fetch,
) {
  if (!config.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY no está configurada.');
  }
  return createClient(
    config.SUPABASE_URL,
    config.SUPABASE_SERVICE_ROLE_KEY,
    clientOptions(fetchImplementation),
  );
}
