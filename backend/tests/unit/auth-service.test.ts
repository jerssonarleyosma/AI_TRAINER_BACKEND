import { describe, expect, it } from 'vitest';
import { AuthProviderError } from '../../src/errors/auth-provider-error.js';
import { AuthService } from '../../src/services/auth.service.js';
import { mockAuthGateway, testSession } from '../fixtures/auth.js';

describe('Casos de uso de autenticación', () => {
  it('construye redirecciones solo desde APP_URL', async () => {
    const gateway = mockAuthGateway();
    const service = new AuthService(gateway, 'https://app.example.test');
    const credentials = {
      email: 'owner@example.test',
      password: 'test-only-passphrase',
    };
    await service.register(credentials);
    expect(gateway.register).toHaveBeenCalledExactlyOnceWith(
      credentials,
      'https://app.example.test/api/auth/confirm?type=signup',
    );
    await service.requestRecovery(credentials.email, 'test-only-state');
    expect(gateway.requestRecovery).toHaveBeenCalledExactlyOnceWith(
      credentials.email,
      'https://app.example.test/api/auth/confirm?type=recovery&state=test-only-state',
    );
  });

  it('no revela registro duplicado o limitación por correo', async () => {
    const gateway = mockAuthGateway();
    const service = new AuthService(gateway, 'http://localhost:3000');
    for (const reason of ['conflict', 'email_throttled'] as const) {
      gateway.register.mockRejectedValueOnce(new AuthProviderError(reason));
      await expect(
        service.register({
          email: 'owner@example.test',
          password: 'test-only-passphrase',
        }),
      ).resolves.toBeUndefined();
    }
  });

  it('no revela cuenta inexistente o limitación por correo al recuperar', async () => {
    const gateway = mockAuthGateway();
    const service = new AuthService(gateway, 'http://localhost:3000');
    for (const reason of ['not_found', 'email_throttled'] as const) {
      gateway.requestRecovery.mockRejectedValueOnce(
        new AuthProviderError(reason),
      );
      await expect(
        service.requestRecovery('owner@example.test', 'test-state'),
      ).resolves.toBeUndefined();
    }
  });

  it('rechaza una sesión expirada antes de contactar al proveedor', async () => {
    const gateway = mockAuthGateway();
    const service = new AuthService(gateway, 'http://localhost:3000');
    await expect(
      service.resetPassword(
        { ...testSession(), expiresAt: 1 },
        'test-only-new-passphrase',
      ),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'INVALID_RECOVERY_SESSION',
    });
    expect(gateway.resetPassword).not.toHaveBeenCalled();
  });
});
