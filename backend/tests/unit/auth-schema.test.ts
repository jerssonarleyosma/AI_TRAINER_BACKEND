import { describe, expect, it } from 'vitest';
import {
  confirmSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from '../../src/schemas/auth.schema.js';

describe('Esquemas de autenticación', () => {
  it('normaliza correo sin modificar la contraseña', () => {
    expect(
      registerSchema.parse({
        email: 'Owner@Example.test',
        password: '  passphrase with spaces  ',
      }),
    ).toEqual({
      email: 'owner@example.test',
      password: '  passphrase with spaces  ',
    });
  });

  it.each([
    { email: 'invalid', password: 'a-long-passphrase' },
    { email: 'owner@example.test', password: 'short' },
    { email: 'owner@example.test', password: 'x'.repeat(73) },
    { email: 'owner@example.test', password: '🔒'.repeat(25) },
    {
      email: 'owner@example.test',
      password: 'a-long-passphrase',
      role: 'admin',
    },
    {
      email: 'owner@example.test',
      password: 'a-long-passphrase',
      redirectTo: 'https://evil.test',
    },
  ])('rechaza entradas inválidas y campos no permitidos', (input) => {
    expect(registerSchema.safeParse(input).success).toBe(false);
  });

  it('no impone la política de alta a contraseñas existentes durante login', () => {
    expect(
      loginSchema.safeParse({ email: 'owner@example.test', password: 'legacy' })
        .success,
    ).toBe(true);
  });

  it('requiere estado para recuperación y rechaza redirecciones arbitrarias', () => {
    expect(
      confirmSchema.safeParse({ type: 'recovery', token_hash: 'test-hash' })
        .success,
    ).toBe(false);
    expect(
      confirmSchema.safeParse({
        type: 'signup',
        token_hash: 'test-hash',
        next: 'https://evil.test',
      }).success,
    ).toBe(false);
    expect(resetPasswordSchema.safeParse({ password: 'short' }).success).toBe(
      false,
    );
  });
});
