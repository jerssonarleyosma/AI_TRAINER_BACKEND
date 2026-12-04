import express from 'express';
import request from 'supertest';
import { parseSetCookie } from 'cookie';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { parseEnvironment } from '../../src/config/env.js';
import { AuthCookies } from '../../src/utils/auth-cookies.js';
import { testSession } from '../fixtures/auth.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';
import {
  newSessionCredential,
  parseSessionCredential,
} from '../../src/utils/session-crypto.js';

describe('Cookies de autenticación', () => {
  it('usa Secure, prefijo host y ninguna Domain en producción', async () => {
    const cookies = new AuthCookies(
      parseEnvironment({
        ...testSupabaseEnvironment,
        NODE_ENV: 'production',
        APP_URL: 'https://app.example.test',
      }),
    );
    const app = express();
    app.get('/', (_request, response) => {
      cookies.setSession(response, newSessionCredential().cookie, 3600);
      response.sendStatus(204);
    });
    const response = await request(app).get('/').expect(204);
    const headers = z.array(z.string()).parse(response.headers['set-cookie']);
    const access = headers
      .map((header) => parseSetCookie(header))
      .find((cookie) => cookie.name === '__Host-at-session');
    expect(access).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
    expect(access?.domain).toBeUndefined();
  });

  it('rechaza sesiones demasiado grandes antes de escribir cookies', () => {
    const cookies = new AuthCookies(parseEnvironment(testSupabaseEnvironment));
    const response = express.response;
    expect(() =>
      cookies.set(response, 'session', 'a'.repeat(4000), 3600),
    ).toThrow('No se pudo establecer la sesión');
  });

  it('rechaza una cookie de recuperación expirada o de otro propósito', () => {
    const cookies = new AuthCookies(parseEnvironment(testSupabaseEnvironment));
    for (const value of [
      cookies.signed.create(
        'recovery-session',
        0,
        JSON.stringify(testSession()),
      ),
      cookies.signed.create('csrf', 600, JSON.stringify(testSession())),
      testSession().accessToken,
    ]) {
      expect(parseSessionCredential(value)).toBeNull();
    }
  });
});
