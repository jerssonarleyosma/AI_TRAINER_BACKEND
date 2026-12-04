import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const payloadSchema = z
  .object({
    value: z.string(),
    expiresAt: z.number().int(),
    purpose: z.enum(['csrf', 'recovery-state', 'recovery-session']),
  })
  .strict();

type Purpose = z.infer<typeof payloadSchema>['purpose'];

export function equalSecrets(first: string, second: string): boolean {
  const left = Buffer.from(first);
  const right = Buffer.from(second);
  return left.length === right.length && timingSafeEqual(left, right);
}

// HMAC de contexto/CSRF, no genera JWT ni sustituye Supabase Auth.
export class SignedValue {
  constructor(private readonly secret: string) {}

  private signature(payload: string): string {
    return createHmac('sha256', Buffer.from(this.secret, 'hex'))
      .update(payload)
      .digest('base64url');
  }

  create(
    purpose: Purpose,
    seconds: number,
    value = randomBytes(32).toString('base64url'),
  ): string {
    const payload = Buffer.from(
      JSON.stringify({
        purpose,
        value,
        expiresAt: Date.now() + seconds * 1000,
      }),
    ).toString('base64url');
    return `${payload}.${this.signature(payload)}`;
  }

  read(serialized: string | undefined, purpose: Purpose): string | null {
    if (!serialized || serialized.length > 8192) return null;
    const parts = serialized.split('.');
    if (parts.length !== 2) return null;
    const [payload, signature] = parts;
    if (
      !payload ||
      !signature ||
      !equalSecrets(signature, this.signature(payload))
    )
      return null;
    try {
      const parsed = payloadSchema.safeParse(
        JSON.parse(
          Buffer.from(payload, 'base64url').toString('utf8'),
        ) as unknown,
      );
      if (
        !parsed.success ||
        parsed.data.purpose !== purpose ||
        parsed.data.expiresAt <= Date.now()
      ) {
        return null;
      }
      return parsed.data.value;
    } catch {
      return null;
    }
  }
}
