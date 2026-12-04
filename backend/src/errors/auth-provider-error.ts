export type AuthFailure =
  | 'credentials'
  | 'conflict'
  | 'invalid_link'
  | 'invalid_session'
  | 'rate_limit'
  | 'email_throttled'
  | 'not_found'
  | 'password_policy'
  | 'configuration'
  | 'unavailable';

export class AuthProviderError extends Error {
  constructor(public readonly reason: AuthFailure) {
    super('La operación del proveedor de identidad no pudo completarse.');
    this.name = 'AuthProviderError';
  }
}
