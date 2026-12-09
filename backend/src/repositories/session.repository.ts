import type { Pool, PoolClient, QueryResult } from 'pg';
import { z } from 'zod';
import { SessionStoreError } from '../errors/session-store-error.js';
import type {
  SessionCredential,
  SessionStore,
  SessionTransaction,
  StoredSession,
} from '../types/session.js';

const rowSchema = z.object({
  id: z.uuid(),
  secret_hash: z.string(),
  user_id: z.uuid(),
  provider_session_id: z.uuid(),
  purpose: z.enum(['login', 'recovery']),
  encrypted_tokens: z.string().nullable(),
  expires_at: z.date(),
  revoked_at: z.date().nullable(),
  provider_active: z.boolean(),
});

async function query(
  client: PoolClient,
  sql: string,
  values: (string | Date)[] = [],
): Promise<QueryResult<Record<string, unknown>>> {
  try {
    return await client.query<Record<string, unknown>>(sql, values);
  } catch (error: unknown) {
    const code = z.object({ code: z.string() }).safeParse(error);
    throw new SessionStoreError(
      code.success && code.data.code === '55P03' ? 'busy' : 'unavailable',
    );
  }
}

function parseRow(row: unknown): StoredSession {
  const value = rowSchema.safeParse(row);
  if (!value.success) throw new SessionStoreError('unavailable');
  const data = value.data;
  return {
    id: data.id,
    secretHash: data.secret_hash,
    userId: data.user_id,
    providerSessionId: data.provider_session_id,
    purpose: data.purpose,
    encryptedTokens: data.encrypted_tokens,
    expiresAt: data.expires_at.getTime(),
    revoked: data.revoked_at !== null,
    providerActive: data.provider_active,
  };
}

export class PostgresSessionRepository implements SessionStore {
  readonly configured: boolean;

  constructor(private readonly pool: Pool | null) {
    this.configured = pool !== null;
  }

  private async transaction<T>(
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (!this.pool) throw new SessionStoreError('unavailable');
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch {
      throw new SessionStoreError('unavailable');
    }
    let broken = false;
    const onError = () => {
      broken = true;
    };
    client.on('error', onError);
    try {
      await query(client, 'begin');
      await query(client, "set local statement_timeout = '3000ms'");
      await query(
        client,
        "set local idle_in_transaction_session_timeout = '30000ms'",
      );
      const role = await query(
        client,
        `
        select current_user = 'backend_sessions_login'
          and not (rolsuper or rolbypassrls or rolcreatedb or rolcreaterole)
          and pg_has_role(current_user, 'backend_session_worker', 'USAGE') as safe
        from pg_roles where rolname = current_user
      `,
      );
      if (role.rows[0]?.['safe'] !== true)
        throw new SessionStoreError('unavailable');
      const result = await operation(client);
      await query(client, 'commit');
      return result;
    } catch (error: unknown) {
      try {
        await client.query('rollback');
      } catch {
        broken = true;
      }
      throw error;
    } finally {
      client.removeListener('error', onError);
      client.release(broken);
    }
  }

  async create(session: StoredSession): Promise<void> {
    await this.transaction(async (client) => {
      const result = await query(
        client,
        `
        insert into app_private.backend_sessions
          (id, secret_hash, user_id, provider_session_id, purpose, encrypted_tokens, expires_at)
        select $1, $2, $3, $4, $5, $6, $7
        where app_private.auth_session_exists($3, $4)
      `,
        [
          session.id,
          session.secretHash,
          session.userId,
          session.providerSessionId,
          session.purpose,
          session.encryptedTokens ?? '',
          new Date(session.expiresAt),
        ],
      );
      if (result.rowCount !== 1) throw new SessionStoreError('unavailable');
    });
  }

  countLoginSessions(start: Date, end: Date): Promise<number> {
    return this.transaction(async (client) => {
      const result = await query(
        client,
        `
        select count(*)::integer as count
        from app_private.backend_sessions
        where purpose = 'login'
          and created_at >= $1
          and created_at < $2
      `,
        [start, end],
      );
      const count = z
        .number()
        .int()
        .nonnegative()
        .safeParse(result.rows[0]?.['count']);
      if (!count.success) throw new SessionStoreError('unavailable');
      return count.data;
    });
  }

  private async load(
    client: PoolClient,
    credential: SessionCredential,
    locked: boolean,
  ): Promise<StoredSession | null> {
    const result = await query(
      client,
      `
      select *, app_private.auth_session_exists(user_id, provider_session_id) as provider_active
      from app_private.backend_sessions
      where id = $1 and secret_hash = $2
      ${locked ? 'for update nowait' : ''}
    `,
      [credential.id, credential.secretHash],
    );
    return result.rows[0] ? parseRow(result.rows[0]) : null;
  }

  read(credential: SessionCredential): Promise<StoredSession | null> {
    return this.transaction((client) => this.load(client, credential, false));
  }

  locked<T>(
    credential: SessionCredential,
    operation: (
      session: StoredSession | null,
      transaction: SessionTransaction,
    ) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (client) => {
      const session = await this.load(client, credential, true);
      const transaction: SessionTransaction = {
        updateTokens: async (ciphertext) => {
          await query(
            client,
            `
            update app_private.backend_sessions
            set encrypted_tokens = $3, updated_at = clock_timestamp()
            where id = $1 and secret_hash = $2 and revoked_at is null
          `,
            [credential.id, credential.secretHash, ciphertext],
          );
        },
        revoke: async () => {
          await query(
            client,
            `
            update app_private.backend_sessions
            set revoked_at = coalesce(revoked_at, clock_timestamp()),
              encrypted_tokens = null, updated_at = clock_timestamp()
            where id = $1 and secret_hash = $2
          `,
            [credential.id, credential.secretHash],
          );
        },
      };
      return operation(session, transaction);
    });
  }
}
