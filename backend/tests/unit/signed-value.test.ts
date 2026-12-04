import { describe, expect, it } from 'vitest';
import { SignedValue } from '../../src/utils/signed-value.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';

describe('Contextos firmados de CSRF y recuperación', () => {
  const signer = new SignedValue(testSupabaseEnvironment.AUTH_COOKIE_SECRET);

  it('verifica firma y propósito', () => {
    const value = signer.create('csrf', 60, 'test-only-nonce');
    expect(signer.read(value, 'csrf')).toBe('test-only-nonce');
    expect(signer.read(value, 'recovery-state')).toBeNull();
  });

  it('rechaza manipulación y otra clave', () => {
    const value = signer.create('csrf', 60);
    expect(signer.read(`${value}x`, 'csrf')).toBeNull();
    expect(new SignedValue('1'.repeat(64)).read(value, 'csrf')).toBeNull();
  });

  it('rechaza expiración y valores malformados', () => {
    expect(signer.read(signer.create('csrf', 0), 'csrf')).toBeNull();
    for (const value of [
      undefined,
      '',
      'invalid',
      'a.b.c',
      'a.b',
      'x'.repeat(8193),
    ]) {
      expect(signer.read(value, 'csrf')).toBeNull();
    }
  });

  it('crea nonces distintos sin almacenar estado en el servidor', () => {
    expect(signer.create('csrf', 60)).not.toBe(signer.create('csrf', 60));
  });
});
