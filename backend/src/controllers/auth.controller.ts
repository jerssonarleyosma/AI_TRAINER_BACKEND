import type { RequestHandler } from 'express';
import type { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import type {
  confirmSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from '../schemas/auth.schema.js';
import type { AuthService } from '../services/auth.service.js';
import type { Credentials } from '../types/auth.js';
import type { ApiSuccess } from '../types/api-response.js';
import type { AuthCookies } from '../utils/auth-cookies.js';
import { equalSecrets } from '../utils/signed-value.js';
import { randomBytes } from 'node:crypto';
import type { SessionService } from '../services/session.service.js';
import type { AuthContext } from '../types/session.js';
import type { UserRoleReader } from '../types/roles.js';

type ValidatedHandler<T> = RequestHandler<
  Record<string, string>,
  ApiSuccess<null>,
  unknown,
  Record<string, unknown>,
  { validated: T }
>;

export class AuthController {
  constructor(
    private readonly service: AuthService,
    private readonly cookies: AuthCookies,
    private readonly sessions: SessionService,
    private readonly userRoles: UserRoleReader,
  ) {}

  csrf: RequestHandler = (request, response) => {
    if (request.get('Sec-Fetch-Site') === 'cross-site') {
      throw new AppError(403, 'ORIGIN_FORBIDDEN', 'Origen no permitido');
    }
    const value = `${randomBytes(32).toString('base64url')}.${this.cookies.csrfContext(request)}`;
    const token = this.cookies.signed.create('csrf', 3600, value);
    this.cookies.set(response, 'csrf', token, 3600);
    response.json({
      success: true,
      data: { csrfToken: token },
      message: 'Protección CSRF preparada',
    });
  };

  register: ValidatedHandler<Credentials> = async (_request, response) => {
    await this.service.register(response.locals.validated);
    response.status(201).json({
      success: true,
      data: null,
      message: 'Si el registro procede, recibirás un correo de confirmación',
    });
  };

  login: ValidatedHandler<Credentials> = async (request, response) => {
    await this.sessions.logout(
      undefined,
      this.cookies.read(request, 'recovery'),
    );
    const session = await this.sessions.login(response.locals.validated);
    this.cookies.setSession(response, session.cookie, session.seconds);
    response.json({ success: true, data: null, message: 'Sesión iniciada' });
  };

  forgotPassword: ValidatedHandler<z.infer<typeof forgotPasswordSchema>> =
    async (request, response) => {
      await this.sessions.logout(
        undefined,
        this.cookies.read(request, 'recovery'),
      );
      const state = this.cookies.signed.create('recovery-state', 1200);
      await this.service.requestRecovery(
        response.locals.validated.email,
        state,
      );
      this.cookies.set(response, 'recovery-state', state, 1200);
      this.cookies.clear(response, 'recovery');
      response.json({
        success: true,
        data: null,
        message: 'Si la cuenta existe, recibirás instrucciones de recuperación',
      });
    };

  confirm: ValidatedHandler<z.infer<typeof confirmSchema>> = async (
    request,
    response,
  ) => {
    const input = response.locals.validated;
    if (input.type === 'signup') {
      await this.service.confirmSignup(input.token_hash);
      response.json({
        success: true,
        data: null,
        message: 'Correo confirmado; inicia sesión',
      });
      return;
    }
    const stateCookie = this.cookies.read(request, 'recovery-state');
    if (
      !stateCookie ||
      !equalSecrets(stateCookie, input.state) ||
      this.cookies.signed.read(stateCookie, 'recovery-state') === null
    ) {
      throw new AppError(
        403,
        'RECOVERY_CONTEXT_INVALID',
        'Inicia la recuperación desde este navegador',
      );
    }
    this.sessions.available();
    const session = await this.service.confirmRecovery(input.token_hash);
    const context = await this.sessions.start(session, 'recovery');
    this.cookies.setRecovery(response, context.cookie, context.seconds);
    response.json({
      success: true,
      data: null,
      message: 'Recuperación verificada; establece una contraseña nueva',
    });
  };

  resetPassword: ValidatedHandler<z.infer<typeof resetPasswordSchema>> = async (
    request,
    response,
  ) => {
    await this.sessions.resetRecovery(
      this.cookies.read(request, 'recovery'),
      response.locals.validated.password,
    );
    this.cookies.clearAll(response);
    response.json({
      success: true,
      data: null,
      message: 'Contraseña restablecida; inicia sesión de nuevo',
    });
  };

  me: RequestHandler<
    Record<string, string>,
    unknown,
    unknown,
    Record<string, unknown>,
    { auth: AuthContext }
  > = async (_request, response) => {
    const auth = response.locals.auth;
    const roles = await this.userRoles.getForUser(
      auth.user.id,
      auth.accessToken,
    );
    response.json({
      success: true,
      data: { user: { ...auth.user, roles } },
      message: 'Usuario autenticado',
    });
  };

  refresh: RequestHandler = async (request, response) => {
    await this.sessions.refresh(this.cookies.read(request, 'session'));
    // La cookie opaca es estable: no se emite Set-Cookie durante refresh.
    response.json({ success: true, data: null, message: 'Sesión renovada' });
  };

  logout: RequestHandler = async (request, response) => {
    await this.sessions.logout(
      this.cookies.read(request, 'session'),
      this.cookies.read(request, 'recovery'),
    );
    this.cookies.clearAll(response);
    response.status(204).end();
  };
}
