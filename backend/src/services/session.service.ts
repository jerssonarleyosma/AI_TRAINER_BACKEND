import { AppError } from '../errors/app-error.js';
import { AuthProviderError } from '../errors/auth-provider-error.js';
import { SessionStoreError } from '../errors/session-store-error.js';
import type { AuthSession, Credentials } from '../types/auth.js';
import type {
  AuthContext,
  SessionGateway,
  SessionPurpose,
  SessionStore,
  StoredSession,
  VerifiedIdentity,
} from '../types/session.js';
import {
  newSessionCredential,
  parseSessionCredential,
  type SessionCrypto,
} from '../utils/session-crypto.js';
import type { AuthService } from './auth.service.js';

function invalidSession(): AppError {
  return new AppError(
    401,
    'SESSION_INVALID',
    'La sesión no es válida o ha expirado',
  );
}

export class SessionService {
  constructor(
    private readonly auth: AuthService,
    private readonly gateway: SessionGateway,
    private readonly store: SessionStore,
    private readonly crypto: SessionCrypto | null,
  ) {}

  available(): void {
    if (!this.store.configured || !this.crypto) {
      throw new AppError(
        503,
        'SESSIONS_NOT_CONFIGURED',
        'Sesiones no disponibles',
      );
    }
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    this.available();
    try {
      return await operation();
    } catch (error: unknown) {
      if (error instanceof AppError) throw error;
      if (error instanceof SessionStoreError && error.reason === 'busy') {
        throw new AppError(
          409,
          'SESSION_BUSY',
          'Otra operación de sesión está en curso; reintenta',
        );
      }
      if (
        error instanceof AuthProviderError &&
        ['invalid_session', 'credentials', 'not_found'].includes(error.reason)
      ) {
        throw invalidSession();
      }
      if (error instanceof AuthProviderError && error.reason === 'rate_limit') {
        throw new AppError(
          429,
          'RATE_LIMITED',
          'Demasiadas solicitudes; inténtalo más tarde',
        );
      }
      throw new AppError(
        503,
        'SESSIONS_UNAVAILABLE',
        'Sesiones temporalmente no disponibles',
      );
    }
  }

  private live(row: StoredSession | null, purpose: SessionPurpose): boolean {
    return Boolean(
      row &&
      row.purpose === purpose &&
      !row.revoked &&
      row.providerActive &&
      row.encryptedTokens &&
      row.expiresAt > Date.now(),
    );
  }

  private tokens(row: StoredSession): AuthSession {
    if (!this.crypto || !row.encryptedTokens) throw invalidSession();
    return this.crypto.decrypt(row.encryptedTokens, row.id, row.purpose);
  }

  private assertIdentity(row: StoredSession, identity: VerifiedIdentity): void {
    if (
      identity.user.id !== row.userId ||
      identity.sessionId !== row.providerSessionId ||
      identity.expiresAt * 1000 <= Date.now()
    ) {
      throw new AuthProviderError('invalid_session');
    }
  }

  start(
    session: AuthSession,
    purpose: SessionPurpose,
  ): Promise<{ cookie: string; seconds: number }> {
    return this.run(async () => {
      if (!this.crypto) throw new SessionStoreError('unavailable');
      const identity = await this.gateway.verifyAccessToken(
        session.accessToken,
      );
      const seconds =
        purpose === 'login'
          ? 30 * 24 * 60 * 60
          : Math.min(
              600,
              identity.expiresAt - Math.floor(Date.now() / 1000) - 30,
            );
      if (seconds <= 0) throw invalidSession();
      const { cookie, credential } = newSessionCredential();
      await this.store.create({
        ...credential,
        userId: identity.user.id,
        providerSessionId: identity.sessionId,
        purpose,
        encryptedTokens: this.crypto.encrypt(
          { ...session, expiresAt: identity.expiresAt },
          credential.id,
          purpose,
        ),
        expiresAt: Date.now() + seconds * 1000,
        revoked: false,
        providerActive: true,
      });
      return { cookie, seconds };
    });
  }

  async login(
    credentials: Credentials,
  ): Promise<{ cookie: string; seconds: number }> {
    this.available();
    const session = await this.auth.login(credentials);
    try {
      return await this.start(session, 'login');
    } catch (error: unknown) {
      try {
        await this.gateway.revokeSession(session.accessToken);
      } catch {
        /* Best effort. */
      }
      throw error;
    }
  }

  authenticate(cookie: string | undefined): Promise<AuthContext> {
    const credential = parseSessionCredential(cookie);
    if (!credential) return Promise.reject(invalidSession());
    return this.run(async () => {
      const row = await this.store.read(credential);
      if (!row || !this.live(row, 'login')) throw invalidSession();
      const tokens = this.tokens(row);
      if (tokens.expiresAt * 1000 <= Date.now()) {
        throw new AppError(
          401,
          'ACCESS_TOKEN_EXPIRED',
          'Renueva la sesión antes de continuar',
        );
      }
      const identity = await this.gateway.verifyAccessToken(tokens.accessToken);
      this.assertIdentity(row, identity);
      return { user: identity.user, accessToken: tokens.accessToken };
    });
  }

  async refresh(cookie: string | undefined): Promise<void> {
    const credential = parseSessionCredential(cookie);
    if (!credential) throw invalidSession();
    const success = await this.run(() =>
      this.store.locked(credential, async (row, tx) => {
        if (!row || !this.live(row, 'login')) {
          if (row?.purpose === 'login') await tx.revoke();
          return false;
        }
        const current = this.tokens(row);
        if (current.expiresAt * 1000 > Date.now() + 60000) return true;
        try {
          const updated = await this.gateway.refreshSession(
            current.refreshToken,
          );
          const identity = await this.gateway.verifyAccessToken(
            updated.accessToken,
          );
          this.assertIdentity(row, identity);
          if (!this.crypto) throw new SessionStoreError('unavailable');
          await tx.updateTokens(
            this.crypto.encrypt(
              { ...updated, expiresAt: identity.expiresAt },
              row.id,
              'login',
            ),
          );
          return true;
        } catch (error: unknown) {
          if (
            error instanceof AuthProviderError &&
            error.reason === 'invalid_session'
          ) {
            await tx.revoke();
            return false;
          }
          throw error;
        }
      }),
    );
    if (!success) throw invalidSession();
  }

  async logout(
    cookie: string | undefined,
    recoveryCookie?: string,
  ): Promise<void> {
    await this.logoutContext(cookie, 'login');
    await this.logoutContext(recoveryCookie, 'recovery');
  }

  private async logoutContext(
    cookie: string | undefined,
    purpose: SessionPurpose,
  ): Promise<void> {
    const credential = parseSessionCredential(cookie);
    if (!credential) return;
    await this.run(() =>
      this.store.locked(credential, async (row, tx) => {
        if (!row || row.purpose !== purpose || row.revoked) return;
        if (!row.providerActive) {
          await tx.revoke();
          return;
        }
        try {
          let tokens = this.tokens(row);
          if (tokens.expiresAt * 1000 <= Date.now() + 30000) {
            tokens = await this.gateway.refreshSession(tokens.refreshToken);
            const identity = await this.gateway.verifyAccessToken(
              tokens.accessToken,
            );
            this.assertIdentity(row, identity);
          }
          await this.gateway.revokeSession(tokens.accessToken);
        } catch (error: unknown) {
          if (!(
            error instanceof AuthProviderError &&
            error.reason === 'invalid_session'
          ))
            throw error;
        }
        await tx.revoke();
      }),
    );
  }

  async resetRecovery(
    cookie: string | undefined,
    password: string,
  ): Promise<void> {
    const credential = parseSessionCredential(cookie);
    if (!credential) throw invalidSession();
    const result = await this.run(() =>
      this.store.locked(credential, async (row, tx) => {
        if (!row || !this.live(row, 'recovery'))
          return { failed: true, error: invalidSession() };
        let failed = false;
        let failure: unknown;
        try {
          await this.auth.resetPassword(this.tokens(row), password);
        } catch (error: unknown) {
          failed = true;
          failure = error;
        }
        await tx.revoke();
        return { failed, error: failure };
      }),
    );
    if (result.failed)
      await this.run(() => {
        throw result.error;
      });
  }
}
