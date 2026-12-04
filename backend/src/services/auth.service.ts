import { AppError } from '../errors/app-error.js';
import { AuthProviderError } from '../errors/auth-provider-error.js';
import type { AuthGateway, AuthSession, Credentials } from '../types/auth.js';

function mapFailure(error: unknown): never {
  if (!(error instanceof AuthProviderError)) throw error;
  switch (error.reason) {
    case 'credentials':
    case 'not_found':
      throw new AppError(
        401,
        'INVALID_CREDENTIALS',
        'Correo o contraseña incorrectos',
      );
    case 'invalid_link':
      throw new AppError(
        400,
        'INVALID_AUTH_LINK',
        'Enlace inválido o expirado',
      );
    case 'invalid_session':
      throw new AppError(
        401,
        'INVALID_RECOVERY_SESSION',
        'La recuperación no es válida o ha expirado',
      );
    case 'rate_limit':
    case 'email_throttled':
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Demasiadas solicitudes; inténtalo más tarde',
      );
    case 'password_policy':
      throw new AppError(
        422,
        'PASSWORD_POLICY',
        'La contraseña no cumple la política del proveedor',
      );
    default:
      throw new AppError(
        503,
        'AUTH_UNAVAILABLE',
        'Autenticación temporalmente no disponible',
      );
  }
}

async function providerOperation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error: unknown) {
    mapFailure(error);
  }
}

export class AuthService {
  private readonly confirmationUrl: string;

  constructor(
    private readonly gateway: AuthGateway,
    appUrl: string,
  ) {
    this.confirmationUrl = new URL('/api/auth/confirm', appUrl).toString();
  }

  async register(credentials: Credentials): Promise<void> {
    try {
      await this.gateway.register(
        credentials,
        `${this.confirmationUrl}?type=signup`,
      );
    } catch (error: unknown) {
      // Registro duplicado y alta nueva tienen el mismo contrato público.
      if (
        error instanceof AuthProviderError &&
        ['conflict', 'email_throttled'].includes(error.reason)
      )
        return;
      mapFailure(error);
    }
  }

  login(credentials: Credentials): Promise<AuthSession> {
    return providerOperation(() => this.gateway.login(credentials));
  }

  confirmSignup(tokenHash: string): Promise<void> {
    return providerOperation(() => this.gateway.confirmSignup(tokenHash));
  }

  async requestRecovery(email: string, state: string): Promise<void> {
    const redirectTo = new URL(this.confirmationUrl);
    redirectTo.searchParams.set('type', 'recovery');
    redirectTo.searchParams.set('state', state);
    try {
      await this.gateway.requestRecovery(email, redirectTo.toString());
    } catch (error: unknown) {
      if (
        error instanceof AuthProviderError &&
        ['not_found', 'email_throttled'].includes(error.reason)
      )
        return;
      mapFailure(error);
    }
  }

  confirmRecovery(tokenHash: string): Promise<AuthSession> {
    return providerOperation(() => this.gateway.confirmRecovery(tokenHash));
  }

  async resetPassword(session: AuthSession, password: string): Promise<void> {
    if (session.expiresAt * 1000 <= Date.now() + 30_000) {
      throw new AppError(
        401,
        'INVALID_RECOVERY_SESSION',
        'La recuperación no es válida o ha expirado',
      );
    }
    return providerOperation(() =>
      this.gateway.resetPassword(session, password),
    );
  }
}
