import { vi } from 'vitest';
import type { AuthGateway, AuthSession } from '../../src/types/auth.js';
import type {
  SessionGateway,
  VerifiedIdentity,
} from '../../src/types/session.js';

export function testIdentity(): VerifiedIdentity {
  return {
    user: {
      id: '00000000-0000-4000-8000-000000000002',
      email: 'owner@example.test',
      emailConfirmedAt: '2026-01-01T00:00:00Z',
    },
    sessionId: '10000000-0000-4000-8000-000000000002',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
}

export function testSession(): AuthSession {
  return {
    accessToken: 'test-only-access-not-a-real-jwt',
    refreshToken: 'test-only-refresh-not-a-real-token',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
}

export function mockAuthGateway() {
  return {
    register: vi.fn<AuthGateway['register']>().mockResolvedValue(undefined),
    login: vi.fn<AuthGateway['login']>().mockResolvedValue(testSession()),
    confirmSignup: vi
      .fn<AuthGateway['confirmSignup']>()
      .mockResolvedValue(undefined),
    requestRecovery: vi
      .fn<AuthGateway['requestRecovery']>()
      .mockResolvedValue(undefined),
    confirmRecovery: vi
      .fn<AuthGateway['confirmRecovery']>()
      .mockResolvedValue(testSession()),
    resetPassword: vi
      .fn<AuthGateway['resetPassword']>()
      .mockResolvedValue(undefined),
    verifyAccessToken: vi
      .fn<SessionGateway['verifyAccessToken']>()
      .mockImplementation(() => Promise.resolve(testIdentity())),
    refreshSession: vi
      .fn<SessionGateway['refreshSession']>()
      .mockResolvedValue(testSession()),
    revokeSession: vi
      .fn<SessionGateway['revokeSession']>()
      .mockResolvedValue(undefined),
  } satisfies AuthGateway & SessionGateway;
}
