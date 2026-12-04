import type { AuthError, Session, SupabaseClient } from '@supabase/supabase-js';
import { createPublicSupabaseClient } from '../config/supabase.js';
import {
  AuthProviderError,
  type AuthFailure,
} from '../errors/auth-provider-error.js';
import type { Environment } from '../schemas/env.schema.js';
import type { AuthGateway, AuthSession, Credentials } from '../types/auth.js';
import type { SessionGateway, VerifiedIdentity } from '../types/session.js';
import { z } from 'zod';

function providerFailure(error: AuthError, fallback: AuthFailure): never {
  if (error.code === 'over_email_send_rate_limit')
    throw new AuthProviderError('email_throttled');
  if (error.code === 'user_not_found') throw new AuthProviderError('not_found');
  if (error.status === 429) throw new AuthProviderError('rate_limit');
  if (!error.status || error.status === 408 || error.status >= 500)
    throw new AuthProviderError('unavailable');
  if (['user_already_exists', 'email_exists'].includes(error.code ?? '')) {
    throw new AuthProviderError('conflict');
  }
  if (['weak_password', 'same_password'].includes(error.code ?? '')) {
    throw new AuthProviderError('password_policy');
  }
  throw new AuthProviderError(fallback);
}

function extractSession(session: Session | null): AuthSession {
  if (!session?.expires_at || !session.access_token || !session.refresh_token) {
    throw new AuthProviderError('unavailable');
  }
  return {
    accessToken: session.access_token,
    refreshToken: session.refresh_token,
    expiresAt: session.expires_at,
  };
}

export class SupabaseAuthRepository implements AuthGateway, SessionGateway {
  private readonly newClient: () => SupabaseClient;
  private readonly issuer: string;

  constructor(
    config: Environment,
    fetchImplementation: typeof fetch = globalThis.fetch,
  ) {
    this.issuer = new URL('/auth/v1', config.SUPABASE_URL).toString();
    this.newClient = () => {
      const deadline = Date.now() + 6000;
      const boundedFetch: typeof fetch = async (input, options) => {
        const remaining = deadline - Date.now();
        const unavailable = () =>
          Response.json(
            {
              code: 'request_timeout',
              msg: 'Servicio temporalmente no disponible',
            },
            { status: 408 },
          );
        if (remaining <= 0) return unavailable();
        try {
          const signal = AbortSignal.timeout(remaining);
          return await fetchImplementation(input, {
            ...options,
            signal: options?.signal
              ? AbortSignal.any([signal, options.signal])
              : signal,
          });
        } catch {
          // 408 evita reintentos indefinidos sin declarar credenciales inválidas.
          return unavailable();
        }
      };
      return createPublicSupabaseClient(config, boundedFetch);
    };
  }

  async verifyAccessToken(token: string): Promise<VerifiedIdentity> {
    const client = this.newClient();
    let verified;
    try {
      verified = await client.auth.getClaims(token);
    } catch {
      throw new AuthProviderError('invalid_session');
    }
    if (verified.error) providerFailure(verified.error, 'invalid_session');
    const claims = z
      .object({
        iss: z.literal(this.issuer),
        sub: z.uuid(),
        session_id: z.uuid(),
        aud: z.union([
          z.literal('authenticated'),
          z
            .array(z.string())
            .refine((values) => values.includes('authenticated')),
        ]),
        role: z.literal('authenticated'),
        exp: z
          .number()
          .int()
          .refine((value) => value * 1000 > Date.now()),
        iat: z
          .number()
          .int()
          .nonnegative()
          .refine((value) => value * 1000 <= Date.now() + 30000),
        nbf: z
          .number()
          .int()
          .nonnegative()
          .refine((value) => value * 1000 <= Date.now() + 30000)
          .optional(),
      })
      .refine(
        (value) =>
          value.exp > value.iat &&
          (value.nbf === undefined || value.nbf < value.exp),
        'Claims temporales incoherentes.',
      )
      .safeParse(verified.data?.claims);
    if (!claims.success) throw new AuthProviderError('invalid_session');
    const { data, error } = await client.auth.getUser(token);
    if (error) providerFailure(error, 'invalid_session');
    if (
      !data.user ||
      data.user.id !== claims.data.sub ||
      !data.user.email ||
      !data.user.email_confirmed_at
    ) {
      throw new AuthProviderError('invalid_session');
    }
    return {
      user: {
        id: data.user.id,
        email: data.user.email,
        emailConfirmedAt: data.user.email_confirmed_at,
      },
      sessionId: claims.data.session_id,
      expiresAt: claims.data.exp,
    };
  }

  async refreshSession(refreshToken: string): Promise<AuthSession> {
    const { data, error } = await this.newClient().auth.refreshSession({
      refresh_token: refreshToken,
    });
    if (error) providerFailure(error, 'invalid_session');
    return extractSession(data.session);
  }

  async revokeSession(accessToken: string): Promise<void> {
    // Método oficial: autoriza con el JWT del usuario, no con clave administrativa.
    const { error } = await this.newClient().auth.admin.signOut(
      accessToken,
      'local',
    );
    if (error) providerFailure(error, 'invalid_session');
  }

  async register(credentials: Credentials, redirectTo: string): Promise<void> {
    const client = this.newClient();
    const { data, error } = await client.auth.signUp({
      ...credentials,
      options: { emailRedirectTo: redirectTo },
    });
    if (error) providerFailure(error, 'unavailable');
    if (data.session) {
      await client.auth.signOut({ scope: 'local' });
      throw new AuthProviderError('configuration');
    }
  }

  async login(credentials: Credentials): Promise<AuthSession> {
    const client = this.newClient();
    const { data, error } = await client.auth.signInWithPassword(credentials);
    if (error) providerFailure(error, 'credentials');
    if (!data.user?.email_confirmed_at) {
      await client.auth.signOut({ scope: 'local' });
      throw new AuthProviderError('credentials');
    }
    return extractSession(data.session);
  }

  async confirmSignup(tokenHash: string): Promise<void> {
    const client = this.newClient();
    const { error } = await client.auth.verifyOtp({
      token_hash: tokenHash,
      type: 'signup',
    });
    if (error) providerFailure(error, 'invalid_link');
    // Confirmar el email no inicia una sesión de navegador.
    const { error: signOutError } = await client.auth.signOut({
      scope: 'local',
    });
    if (signOutError) providerFailure(signOutError, 'unavailable');
  }

  async requestRecovery(email: string, redirectTo: string): Promise<void> {
    const { error } = await this.newClient().auth.resetPasswordForEmail(email, {
      redirectTo,
    });
    if (error) providerFailure(error, 'unavailable');
  }

  async confirmRecovery(tokenHash: string): Promise<AuthSession> {
    const { data, error } = await this.newClient().auth.verifyOtp({
      token_hash: tokenHash,
      type: 'recovery',
    });
    if (error) providerFailure(error, 'invalid_link');
    return extractSession(data.session);
  }

  async resetPassword(session: AuthSession, password: string): Promise<void> {
    const client = this.newClient();
    // getUser verifica el JWT con Auth; decodificarlo no sería validación.
    const { data: identity, error: identityError } = await client.auth.getUser(
      session.accessToken,
    );
    if (identityError) providerFailure(identityError, 'invalid_session');
    if (!identity.user) throw new AuthProviderError('invalid_session');
    // Comprueba revocación del refresh token antes de cambiar la contraseña.
    const { data, error } = await client.auth.refreshSession({
      refresh_token: session.refreshToken,
    });
    if (error) providerFailure(error, 'invalid_session');
    if (!data.user || data.user.id !== identity.user.id) {
      throw new AuthProviderError('invalid_session');
    }
    const { error: updateError } = await client.auth.updateUser({ password });
    if (updateError) providerFailure(updateError, 'password_policy');
    const { error: signOutError } = await client.auth.signOut({
      scope: 'global',
    });
    if (signOutError) providerFailure(signOutError, 'unavailable');
  }
}
