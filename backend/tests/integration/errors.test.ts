import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import app from '../../src/app.js';
import { createErrorHandler } from '../../src/middlewares/error-handler.js';

describe('Errores HTTP', () => {
  it('devuelve 404 uniforme', async () => {
    const response = await request(app).get('/api/missing').expect(404);
    expect(response.body).toEqual({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Recurso no encontrado' },
    });
  });

  it('rechaza JSON malformado', async () => {
    const response = await request(app)
      .post('/api/missing')
      .set('Content-Type', 'application/json')
      .send('{"invalid":')
      .expect(400);
    expect(response.body).toEqual({
      success: false,
      error: { code: 'INVALID_JSON', message: 'El cuerpo JSON no es válido' },
    });
  });

  it('limita el tamaño del cuerpo', async () => {
    const response = await request(app)
      .post('/api/missing')
      .send({ content: 'a'.repeat(17 * 1024) })
      .expect(413);
    expect(response.body).toMatchObject({
      error: { code: 'PAYLOAD_TOO_LARGE' },
    });
  });

  it('oculta errores inesperados y no registra sus datos', async () => {
    const log = { info: vi.fn(), error: vi.fn() };
    const failingApp = express();
    failingApp.get('/failure', async () => {
      await Promise.resolve();
      throw new Error('postgres://private-password');
    });
    failingApp.use(createErrorHandler(log));
    const response = await request(failingApp).get('/failure').expect(500);
    expect(response.body).toEqual({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Error interno del servidor' },
    });
    expect(log.error).toHaveBeenCalledExactlyOnceWith({
      event: 'request_failed',
      statusCode: 500,
    });
  });
});
