import { parseCookie, stringifySetCookie } from 'cookie';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { AppError } from '../errors/app-error.js';
import type { Environment } from '../schemas/env.schema.js';
import { SignedValue } from './signed-value.js';

export class AuthCookies {
  readonly signed: SignedValue;
  private readonly secure: boolean;
  private readonly prefix: string;

  constructor(config: Environment) {
    this.secure = config.NODE_ENV === 'production';
    this.prefix = this.secure ? '__Host-at-' : 'at-';
    this.signed = new SignedValue(config.AUTH_COOKIE_SECRET);
  }

  read(request: Pick<Request, 'headers'>, name: string): string | undefined {
    return parseCookie(request.headers.cookie ?? '')[`${this.prefix}${name}`];
  }

  csrfContext(request: Pick<Request, 'headers'>): string {
    return createHash('sha256')
      .update(
        `v1:${this.read(request, 'session') ?? ''}|${this.read(request, 'recovery') ?? ''}`,
      )
      .digest('hex');
  }

  private serialize(name: string, value: string, seconds: number): string {
    const serialized = stringifySetCookie({
      name: `${this.prefix}${name}`,
      value,
      maxAge: Math.max(0, Math.floor(seconds)),
      path: '/',
      httpOnly: true,
      secure: this.secure,
      sameSite: 'lax',
    });
    if (Buffer.byteLength(serialized) > 3800) {
      throw new AppError(
        503,
        'SESSION_TOO_LARGE',
        'No se pudo establecer la sesión',
      );
    }
    return serialized;
  }

  set(response: Response, name: string, value: string, seconds: number): void {
    response.append('Set-Cookie', this.serialize(name, value, seconds));
  }

  clear(response: Response, ...names: string[]): void {
    for (const name of names) this.set(response, name, '', 0);
  }

  setSession(response: Response, cookie: string, seconds: number): void {
    this.set(response, 'session', cookie, seconds);
    this.clear(
      response,
      'access',
      'refresh',
      'recovery',
      'recovery-state',
      'csrf',
    );
  }

  setRecovery(response: Response, cookie: string, seconds: number): void {
    this.set(response, 'recovery', cookie, seconds);
    this.clear(response, 'recovery-state', 'csrf');
  }

  clearAll(response: Response): void {
    this.clear(
      response,
      'session',
      'access',
      'refresh',
      'recovery',
      'recovery-state',
      'csrf',
    );
  }
}
