import { vi } from 'vitest';

// Supertest usa HTTP local; las llamadas externas del SDK deben inyectar fetch.
vi.stubGlobal('fetch', () =>
  Promise.reject(
    new Error(
      'Red externa deshabilitada en las pruebas. Inyecta fetch simulado.',
    ),
  ),
);
