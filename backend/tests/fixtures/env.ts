// Datos ficticios. Ninguna prueba debe contactar este host.
export const testSupabaseEnvironment = {
  SUPABASE_URL: 'https://supabase.example.test',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_only_not_a_real_key',
  AUTH_COOKIE_SECRET: '0'.repeat(64),
};

export const testSessionEnvironment = {
  SESSION_DATABASE_URL:
    'postgresql://backend_sessions_login:test-only-password@database.example.test:6543/postgres',
  SESSION_ENCRYPTION_KEY: '1'.repeat(64),
};
