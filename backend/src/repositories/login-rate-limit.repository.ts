import { createHmac } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { AppError } from '../errors/app-error.js';

export interface LoginRateLimiter {
  consume(identity: string): Promise<{ allowed: boolean; retryAfter: number }>;
}

const budgets = {
  login: { global: 60, globalSeconds: 60, account: 5, accountSeconds: 900 },
  rag: { global: 60, globalSeconds: 60, account: 10, accountSeconds: 60 },
  exam_review: {
    global: 60,
    globalSeconds: 60,
    account: 10,
    accountSeconds: 60,
  },
} as const;

// PostgreSQL, no contadores en memoria ni IPs de cabeceras manipulables.
export class PostgresLoginRateLimiter implements LoginRateLimiter {
  constructor(
    private readonly pool: Pool | null,
    private readonly secret: string,
    private readonly purpose: 'login' | 'rag' | 'exam_review' = 'login',
  ) {}

  private key(value: string): string {
    return createHmac('sha256', this.secret)
      .update(`${this.purpose}-rate-limit:v1:${value}`)
      .digest('hex');
  }

  private async bucket(
    client: PoolClient,
    key: string,
    limit: number,
    seconds: number,
  ): Promise<{ allowed: boolean; retryAfter: number }> {
    const result = await client.query<{
      allowed: boolean;
      retry_after: number;
    }>(
      `
      insert into app_private.login_rate_limits as bucket
        (bucket_key, attempts, window_ends_at)
      values ($1, 1, statement_timestamp() + $3 * interval '1 second')
      on conflict (bucket_key) do update set
        attempts = case
          when bucket.window_ends_at <= statement_timestamp() then 1
          else least(bucket.attempts + 1, $2 + 1) end,
        window_ends_at = case
          when bucket.window_ends_at <= statement_timestamp()
            then statement_timestamp() + $3 * interval '1 second'
          else bucket.window_ends_at end
      returning attempts <= $2 as allowed,
        greatest(1, ceil(extract(epoch from
          (window_ends_at - statement_timestamp()))))::integer as retry_after
      `,
      [key, limit, seconds],
    );
    const row = result.rows[0];
    if (
      !row ||
      typeof row.allowed !== 'boolean' ||
      !Number.isInteger(row.retry_after) ||
      row.retry_after < 1
    ) {
      throw new Error('Resultado de límite inválido.');
    }
    return { allowed: row.allowed, retryAfter: row.retry_after };
  }

  async consume(
    identity: string,
  ): Promise<{ allowed: boolean; retryAfter: number }> {
    if (!this.pool)
      throw new AppError(
        503,
        'AUTH_UNAVAILABLE',
        'Autenticación no disponible',
      );
    let client: PoolClient | undefined;
    let broken = false;
    const onError = () => {
      broken = true;
    };
    try {
      client = await this.pool.connect();
      client.on('error', onError);
      await client.query('begin');
      await client.query("set local statement_timeout = '3000ms'");
      await client.query(
        "set local idle_in_transaction_session_timeout = '10000ms'",
      );
      const role = await client.query<{ safe: boolean }>(`
        select current_user = 'backend_sessions_login'
          and not (rolsuper or rolbypassrls or rolcreatedb or rolcreaterole)
          and pg_has_role(current_user, 'backend_session_worker', 'USAGE') as safe
        from pg_roles where rolname = current_user
      `);
      if (role.rows[0]?.safe !== true) throw new Error('Cuenta no válida.');
      // Siempre se bloquea primero la fila global: orden consistente entre instancias.
      const budget = budgets[this.purpose];
      let result = await this.bucket(
        client,
        this.key('global'),
        budget.global,
        budget.globalSeconds,
      );
      if (result.allowed) {
        result = await this.bucket(
          client,
          this.key(`account:${identity.trim().toLowerCase()}`),
          budget.account,
          budget.accountSeconds,
        );
      }
      // Los rechazos también deben persistir para que el límite sea efectivo.
      await client.query('commit');
      return result;
    } catch {
      if (client) {
        try {
          await client.query('rollback');
        } catch {
          broken = true;
        }
      }
      throw new AppError(
        503,
        'AUTH_UNAVAILABLE',
        'Autenticación no disponible',
      );
    } finally {
      if (client) {
        client.release(broken);
        client.removeListener('error', onError);
      }
    }
  }
}
