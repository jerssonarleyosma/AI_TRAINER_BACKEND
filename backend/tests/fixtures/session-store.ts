import { SessionStoreError } from '../../src/errors/session-store-error.js';
import type {
  SessionCredential,
  SessionStore,
  SessionTransaction,
  StoredSession,
} from '../../src/types/session.js';

// Exclusivo de tests: no se importa nunca desde src/ ni se usa como fallback.
export class TestSessionStore implements SessionStore {
  readonly configured = true;
  readonly rows = new Map<string, StoredSession>();
  private readonly createdAt = new Map<string, Date>();
  private readonly locks = new Set<string>();

  create(session: StoredSession): Promise<void> {
    this.rows.set(session.id, structuredClone(session));
    this.createdAt.set(session.id, new Date());
    return Promise.resolve();
  }

  countLoginSessions(start: Date, end: Date): Promise<number> {
    return Promise.resolve(
      [...this.rows.values()].filter((row) => {
        const createdAt = this.createdAt.get(row.id);
        return (
          row.purpose === 'login' &&
          createdAt !== undefined &&
          createdAt >= start &&
          createdAt < end
        );
      }).length,
    );
  }

  read(credential: SessionCredential): Promise<StoredSession | null> {
    const row = this.rows.get(credential.id);
    return Promise.resolve(
      row?.secretHash === credential.secretHash ? structuredClone(row) : null,
    );
  }

  async locked<T>(
    credential: SessionCredential,
    operation: (
      session: StoredSession | null,
      transaction: SessionTransaction,
    ) => Promise<T>,
  ): Promise<T> {
    if (this.locks.has(credential.id)) throw new SessionStoreError('busy');
    this.locks.add(credential.id);
    try {
      const row = await this.read(credential);
      const result = await operation(row, {
        updateTokens: (value) => {
          if (row) row.encryptedTokens = value;
          return Promise.resolve();
        },
        revoke: () => {
          if (row) {
            row.revoked = true;
            row.encryptedTokens = null;
          }
          return Promise.resolve();
        },
      });
      if (row) this.rows.set(row.id, row);
      return result;
    } finally {
      this.locks.delete(credential.id);
    }
  }
}
