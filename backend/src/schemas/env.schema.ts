import { z } from 'zod';

const httpOriginSchema = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    ['http:', 'https:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash
  );
}, 'Debe ser un origen HTTP o HTTPS sin credenciales ni ruta.');

const optionalValue = (schema: z.ZodType<string>) =>
  z.preprocess(
    (value) => (value === '' ? undefined : value),
    schema.optional(),
  );

const sessionDatabaseUrl = z
  .string()
  .max(8192)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      ['postgres:', 'postgresql:'].includes(url.protocol) &&
      /^backend_sessions_login(?:\.[a-z0-9-]+)?$/.test(url.username) &&
      Boolean(url.password) &&
      Boolean(url.hostname) &&
      url.pathname.length > 1 &&
      !url.search &&
      !url.hash
    );
  }, 'Usa la cuenta técnica backend_sessions_login, sin parámetros de conexión adicionales.');

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    AUTH_PRODUCTION_MODE: z
      .enum(['disabled', 'verify', 'login_only'])
      .default('disabled'),
    RAG_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((value) => value === 'true'),
    EXAMS_ENABLED: z
      .enum(['false', 'true'])
      .default('false')
      .transform((value) => value === 'true'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    APP_URL: httpOriginSchema.default('http://localhost:3000'),
    SUPABASE_URL: httpOriginSchema.refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        url.protocol === 'https:' ||
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      );
    }, 'Supabase requiere HTTPS salvo en un entorno local de loopback.'),
    SUPABASE_PUBLISHABLE_KEY: z
      .string()
      .regex(
        /^sb_publishable_[A-Za-z0-9_-]+$/,
        'Se requiere una clave publicable moderna.',
      ),
    SUPABASE_SERVICE_ROLE_KEY: optionalValue(z.string().trim().min(20).max(512)),
    AUTH_COOKIE_SECRET: z
      .string()
      .regex(
        /^[a-f0-9]{64}$/,
        'Se requieren 32 bytes aleatorios en hexadecimal.',
      ),
    SESSION_DATABASE_URL: optionalValue(sessionDatabaseUrl),
    SESSION_ENCRYPTION_KEY: optionalValue(z.string().regex(/^[a-f0-9]{64}$/)),
    SESSION_DATABASE_CA: optionalValue(
      z.string().max(16384).includes('-----BEGIN CERTIFICATE-----'),
    ),
    AI_PROVIDER: optionalValue(z.enum(['openai'])),
    AI_API_KEY: optionalValue(z.string().trim().min(1).max(4096)),
    AI_MODEL: optionalValue(z.string().trim().min(1).max(100)),
  })
  .superRefine((value, context) => {
    if (
      Boolean(value.SESSION_DATABASE_URL) !==
      Boolean(value.SESSION_ENCRYPTION_KEY)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['SESSION_DATABASE_URL'],
        message: 'Configura URL y clave de cifrado juntas.',
      });
    }
    if (value.SESSION_DATABASE_CA && !value.SESSION_DATABASE_URL) {
      context.addIssue({
        code: 'custom',
        path: ['SESSION_DATABASE_CA'],
        message: 'Requiere la URL de sesiones.',
      });
    }
    if (
      value.SESSION_ENCRYPTION_KEY &&
      value.SESSION_ENCRYPTION_KEY === value.AUTH_COOKIE_SECRET
    ) {
      context.addIssue({
        code: 'custom',
        path: ['SESSION_ENCRYPTION_KEY'],
        message: 'No reutilices la clave de CSRF para cifrar sesiones.',
      });
    }
    const aiConfigurationCount = [
      value.AI_PROVIDER,
      value.AI_API_KEY,
      value.AI_MODEL,
    ].filter(Boolean).length;
    if (aiConfigurationCount !== 0 && aiConfigurationCount !== 3) {
      context.addIssue({
        code: 'custom',
        path: ['AI_API_KEY'],
        message: 'Configura AI_PROVIDER, AI_API_KEY y AI_MODEL juntos.',
      });
    }
  });

export type Environment = z.infer<typeof envSchema>;
