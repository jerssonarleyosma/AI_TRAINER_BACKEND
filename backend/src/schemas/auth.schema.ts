import { z } from 'zod';

const emailSchema = z
  .email()
  .max(254)
  .transform((value) => value.toLowerCase());
const passwordSchema = z
  .string()
  .min(12)
  .max(72)
  .refine(
    (value) => Buffer.byteLength(value, 'utf8') <= 72,
    'La contraseña debe ocupar como máximo 72 bytes UTF-8.',
  );

export const registerSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
  })
  .strict();

// No aplicar la política nueva a contraseñas de cuentas existentes.
export const loginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(1024),
  })
  .strict();

export const forgotPasswordSchema = z.object({ email: emailSchema }).strict();
export const resetPasswordSchema = z
  .object({ password: passwordSchema })
  .strict();

const tokenHashSchema = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[A-Za-z0-9_-]+$/);
export const confirmSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('signup'), token_hash: tokenHashSchema }).strict(),
  z
    .object({
      type: z.literal('recovery'),
      token_hash: tokenHashSchema,
      state: z.string().min(1).max(1024),
    })
    .strict(),
]);

export const authSessionSchema = z
  .object({
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1),
    expiresAt: z.number().int().positive(),
  })
  .strict();
