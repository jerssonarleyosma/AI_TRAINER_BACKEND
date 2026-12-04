import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { z } from 'zod';
import { authSessionSchema } from '../schemas/auth.schema.js';
import type { AuthSession } from '../types/auth.js';
import type { SessionCredential, SessionPurpose } from '../types/session.js';

const credentialSchema = z.object({
  id: z.uuid(),
  secret: z
    .string()
    .length(43)
    .regex(/^[A-Za-z0-9_-]+$/),
});

export function newSessionCredential(): {
  cookie: string;
  credential: SessionCredential;
} {
  const id = randomUUID();
  const secret = randomBytes(32).toString('base64url');
  return {
    cookie: `${id}.${secret}`,
    credential: {
      id,
      secretHash: createHash('sha256').update(secret).digest('hex'),
    },
  };
}

export function parseSessionCredential(
  cookie: string | undefined,
): SessionCredential | null {
  if (!cookie || cookie.length > 128) return null;
  const parts = cookie.split('.');
  if (parts.length !== 2) return null;
  const result = credentialSchema.safeParse({ id: parts[0], secret: parts[1] });
  if (!result.success) return null;
  return {
    id: result.data.id,
    secretHash: createHash('sha256').update(result.data.secret).digest('hex'),
  };
}

export class SessionCrypto {
  private readonly key: Buffer;

  constructor(secret: string) {
    if (!/^[a-f0-9]{64}$/.test(secret))
      throw new Error('Clave de cifrado inválida.');
    this.key = Buffer.from(secret, 'hex');
  }

  encrypt(session: AuthSession, id: string, purpose: SessionPurpose): string {
    const plaintext = JSON.stringify(authSessionSchema.parse(session));
    if (Buffer.byteLength(plaintext) > 65536)
      throw new Error('Sesión demasiado grande.');
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(`ai-trainer-session:v1:${id}:${purpose}`));
    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    return [
      'v1',
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      encrypted.toString('base64url'),
    ].join('.');
  }

  decrypt(
    ciphertext: string,
    id: string,
    purpose: SessionPurpose,
  ): AuthSession {
    if (ciphertext.length > 131072) throw new Error('Sesión cifrada inválida.');
    const [version, iv, tag, encrypted, extra] = ciphertext.split('.');
    if (version !== 'v1' || !iv || !tag || !encrypted || extra !== undefined) {
      throw new Error('Sesión cifrada inválida.');
    }
    const nonce = Buffer.from(iv, 'base64url');
    const authTag = Buffer.from(tag, 'base64url');
    if (nonce.length !== 12 || authTag.length !== 16)
      throw new Error('Sesión cifrada inválida.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, nonce);
    decipher.setAAD(Buffer.from(`ai-trainer-session:v1:${id}:${purpose}`));
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(encrypted, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
    return authSessionSchema.parse(JSON.parse(plaintext) as unknown);
  }
}
