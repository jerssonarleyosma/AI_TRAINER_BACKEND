import type { AuthSession } from './auth.js';

export interface SessionUser {
  id: string;
  email: string;
  emailConfirmedAt: string;
}

export interface VerifiedIdentity {
  user: SessionUser;
  sessionId: string;
  expiresAt: number;
}

export interface SessionGateway {
  verifyAccessToken(token: string): Promise<VerifiedIdentity>;
  refreshSession(refreshToken: string): Promise<AuthSession>;
  revokeSession(accessToken: string): Promise<void>;
}

export interface SessionCredential {
  id: string;
  secretHash: string;
}

export type SessionPurpose = 'login' | 'recovery';

export interface StoredSession extends SessionCredential {
  userId: string;
  providerSessionId: string;
  purpose: SessionPurpose;
  encryptedTokens: string | null;
  expiresAt: number;
  revoked: boolean;
  providerActive: boolean;
}

export interface SessionTransaction {
  updateTokens(ciphertext: string): Promise<void>;
  revoke(): Promise<void>;
}

export interface SessionStore {
  readonly configured: boolean;
  create(session: StoredSession): Promise<void>;
  countLoginSessions(start: Date, end: Date): Promise<number>;
  read(credential: SessionCredential): Promise<StoredSession | null>;
  locked<T>(
    credential: SessionCredential,
    operation: (
      session: StoredSession | null,
      transaction: SessionTransaction,
    ) => Promise<T>,
  ): Promise<T>;
}

export interface AuthContext {
  user: SessionUser;
  accessToken: string;
}
