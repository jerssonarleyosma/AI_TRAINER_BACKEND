import { envSchema, type Environment } from '../schemas/env.schema.js';

export function parseEnvironment(input: NodeJS.ProcessEnv): Environment {
  const result = envSchema.safeParse(input);
  if (!result.success) {
    const fields = [
      ...new Set(result.error.issues.map((issue) => issue.path.join('.'))),
    ];
    // Solo se informan nombres; los valores podrían contener secretos.
    throw new Error(`Configuración de entorno inválida: ${fields.join(', ')}`);
  }
  if (
    result.data.NODE_ENV === 'production' &&
    (!input.APP_URL || new URL(result.data.APP_URL).protocol !== 'https:')
  ) {
    throw new Error(
      'APP_URL debe definirse explícitamente con HTTPS en producción.',
    );
  }
  if (
    result.data.NODE_ENV === 'production' &&
    new URL(result.data.SUPABASE_URL).protocol !== 'https:'
  ) {
    throw new Error('SUPABASE_URL debe usar HTTPS en producción.');
  }
  return result.data;
}
