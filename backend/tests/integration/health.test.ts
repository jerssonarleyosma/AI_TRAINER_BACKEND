import request from 'supertest';
import { describe, expect, it } from 'vitest';
import app from '../../src/app.js';

describe('GET /api/health', () => {
  it('responde con el contrato público sin información interna', async () => {
    const response = await request(app).get('/api/health').expect(200);
    expect(response.body).toEqual({
      success: true,
      data: { status: 'ok' },
      message: 'Backend operativo',
    });
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
