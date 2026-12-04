import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  newSessionCredential,
  parseSessionCredential,
  SessionCrypto,
} from '../../src/utils/session-crypto.js';
import { testSession } from '../fixtures/auth.js';
import { testSessionEnvironment } from '../fixtures/env.js';

describe('Credenciales opacas y cifrado de sesiones', () => {
  const crypto = new SessionCrypto(
    testSessionEnvironment.SESSION_ENCRYPTION_KEY,
  );

  it('genera secretos distintos y solo conserva su hash', () => {
    const first = newSessionCredential();
    expect(parseSessionCredential(first.cookie)).toEqual(first.credential);
    expect(newSessionCredential().cookie).not.toBe(first.cookie);
    expect(first.credential.secretHash).not.toContain(
      first.cookie.split('.')[1],
    );
  });

  it.each([undefined, '', 'forged', 'a.b.c', 'x'.repeat(129)])(
    'rechaza cookies inválidas',
    (value) => {
      expect(parseSessionCredential(value)).toBeNull();
    },
  );

  it('cifra los tokens con nonce aleatorio y recupera su contenido', () => {
    const id = randomUUID();
    const tokens = testSession();
    const first = crypto.encrypt(tokens, id, 'login');
    expect(first).not.toContain(tokens.accessToken);
    expect(first).not.toContain(tokens.refreshToken);
    expect(crypto.decrypt(first, id, 'login')).toEqual(tokens);
    expect(crypto.encrypt(tokens, id, 'login')).not.toBe(first);
  });

  it('detecta manipulación, intercambio entre filas/propósitos y otra clave', () => {
    const id = randomUUID();
    const encrypted = crypto.encrypt(testSession(), id, 'login');
    const parts = encrypted.split('.');
    parts[2] = Buffer.alloc(16).toString('base64url');
    expect(() => crypto.decrypt(parts.join('.'), id, 'login')).toThrow();
    expect(() => crypto.decrypt(encrypted, randomUUID(), 'login')).toThrow();
    expect(() => crypto.decrypt(encrypted, id, 'recovery')).toThrow();
    expect(() =>
      new SessionCrypto('2'.repeat(64)).decrypt(encrypted, id, 'login'),
    ).toThrow();
  });

  it('admite tokens mayores que una cookie sin exponerlos al navegador', () => {
    const id = randomUUID();
    const session = { ...testSession(), accessToken: 'a'.repeat(6000) };
    expect(
      crypto.decrypt(crypto.encrypt(session, id, 'login'), id, 'login'),
    ).toEqual(session);
  });
});
