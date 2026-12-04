export interface Credentials {
  email: string;
  password: string;
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface AuthGateway {
  register(credentials: Credentials, redirectTo: string): Promise<void>;
  login(credentials: Credentials): Promise<AuthSession>;
  confirmSignup(tokenHash: string): Promise<void>;
  requestRecovery(email: string, redirectTo: string): Promise<void>;
  confirmRecovery(tokenHash: string): Promise<AuthSession>;
  resetPassword(session: AuthSession, password: string): Promise<void>;
}
