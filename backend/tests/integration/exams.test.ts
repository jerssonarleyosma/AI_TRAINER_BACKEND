import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { ExamService } from '../../src/services/exam.service.js';
import type { ExamRepository } from '../../src/repositories/exam.repository.js';
import { mockAuthGateway } from '../fixtures/auth.js';
import { TestSessionStore } from '../fixtures/session-store.js';
import { AppError } from '../../src/errors/app-error.js';

const id = '60000000-0000-4000-8000-000000000001';
const path = `/api/training/exams/attempts/${id}/submit`;
const csrfSchema = z.object({ data: z.object({ csrfToken: z.string() }) });
async function harness(enabled = true) {
  vi.stubEnv('EXAMS_ENABLED', enabled ? 'true' : 'false');
  const calls = vi.fn<(...args: unknown[]) => Promise<unknown>>();
  const repository: ExamRepository = {
    async call<T>(
      name: string,
      args: Record<string, unknown>,
      token: string,
      schema: z.ZodType<T>,
    ) {
      return schema.parse(await calls(name, args, token));
    },
  };
  const ai = {
    suggestOpenAnswer: vi
      .fn()
      .mockResolvedValue({ suggestedCorrect: true, reason: 'Cumple.' }),
  };
  const gateway = mockAuthGateway();
  const roles = { getForUser: vi.fn().mockResolvedValue(['asesor']) };
  const app = createApp(
    { info: vi.fn(), error: vi.fn() },
    {
      authGateway: gateway,
      sessionGateway: gateway,
      sessionStore: new TestSessionStore(),
      userRoleReader: roles,
      examService: new ExamService(repository, ai),
      examSuggestionLimiter: {
        consume: vi.fn().mockResolvedValue({ allowed: true, retryAfter: 60 }),
      },
    },
  );
  const agent = request.agent(app);
  const before = csrfSchema.parse((await agent.get('/api/auth/csrf')).body).data
    .csrfToken;
  await agent
    .post('/api/auth/login')
    .set('Origin', 'http://localhost:3000')
    .set('X-CSRF-Token', before)
    .send({ email: 'owner@example.test', password: 'test-only-passphrase' })
    .expect(200);
  const token = csrfSchema.parse((await agent.get('/api/auth/csrf')).body).data
    .csrfToken;
  return { app, agent, token, calls, ai };
}
afterEach(() => vi.unstubAllEnvs());
describe('API de exámenes con cookies, Origin y CSRF existentes', () => {
  it('consulta duración antes del inicio sin devolver preguntas ni crear intentos', async () => {
    const { agent, calls } = await harness();
    const preview = {
      documentId: id,
      ready: true,
      questionCount: 8,
      durationSeconds: 600,
    };
    calls.mockResolvedValueOnce(preview);
    const response = await agent
      .get(`/api/training/exams/documents/${id}/preview`)
      .expect(200);
    expect(response.body).toEqual({
      success: true,
      data: preview,
      message: 'Operación de examen completada',
    });
    expect(calls.mock.calls.map(([name]) => name)).toEqual([
      'training_exam_preview',
    ]);
  });
  it('el preview requiere sesión y respeta la desactivación', async () => {
    const { app, calls } = await harness();
    await request(app)
      .get(`/api/training/exams/documents/${id}/preview`)
      .expect(401);
    expect(calls).not.toHaveBeenCalled();
    const disabled = await harness(false);
    await disabled.agent
      .get(`/api/training/exams/documents/${id}/preview`)
      .expect(503);
    expect(disabled.calls).not.toHaveBeenCalled();
  });
  it('muestra no configurado sin inventar una duración', async () => {
    const { agent, calls } = await harness();
    calls.mockResolvedValueOnce({
      documentId: id,
      ready: false,
      questionCount: 8,
      durationSeconds: null,
    });
    const response = await agent
      .get(`/api/training/exams/documents/${id}/preview`)
      .expect(200);
    expect(response.body).toMatchObject({
      data: { ready: false, durationSeconds: null },
    });
  });
  it('protege la configuración de tiempo con Origin y CSRF', async () => {
    const { agent, token, calls } = await harness();
    const route = `/api/training/exams/lessons/${id}/checkpoint`;
    await agent
      .put(route)
      .set('Origin', 'http://localhost:3000')
      .send({ durationSeconds: 60 })
      .expect(403);
    await agent
      .put(route)
      .set('Origin', 'https://attacker.invalid')
      .set('X-CSRF-Token', token)
      .send({ durationSeconds: 60 })
      .expect(403);
    await agent
      .put(route)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ durationSeconds: 60, correctIndex: 1 })
      .expect(422);
    expect(calls).not.toHaveBeenCalled();
    calls.mockResolvedValueOnce(null);
    await agent
      .put(route)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ durationSeconds: 60 })
      .expect(200);
    expect(calls.mock.calls[0]?.[0]).toBe('training_exam_configure_checkpoint');
  });
  it('propaga autorización del servidor sin revelar checkpoints ajenos', async () => {
    const { agent, calls } = await harness();
    calls.mockRejectedValueOnce(
      new AppError(404, 'EXAM_NOT_FOUND', 'Examen o respuesta no disponible.'),
    );
    const response = await agent
      .get(`/api/training/exams/documents/${id}/checkpoints`)
      .expect(404);
    expect(response.body).not.toHaveProperty('data');
  });
  it('está desactivada por defecto sin tocar el login', async () => {
    const { agent, token, calls } = await harness(false);
    const res = await agent
      .post(path)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({})
      .expect(503);
    expect(res.body).toMatchObject({ error: { code: 'EXAMS_NOT_READY' } });
    expect(calls).not.toHaveBeenCalled();
    await agent.get('/api/auth/me').expect(200);
  });
  it('exige autenticación', async () => {
    const { app, calls } = await harness();
    await request(app).post(path).send({}).expect(401);
    expect(calls).not.toHaveBeenCalled();
  });
  it('rechaza Origin ajeno y CSRF ausente', async () => {
    const { agent, token, calls } = await harness();
    await agent
      .post(path)
      .set('Origin', 'https://attacker.invalid')
      .set('X-CSRF-Token', token)
      .send({})
      .expect(403);
    await agent
      .post(path)
      .set('Origin', 'http://localhost:3000')
      .send({})
      .expect(403);
    expect(calls).not.toHaveBeenCalled();
  });
  it('no acepta una nota enviada por el asesor', async () => {
    const { agent, token, calls } = await harness();
    await agent
      .post(path)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ grade: 10 })
      .expect(422);
    expect(calls).not.toHaveBeenCalled();
  });
  it('cierra el endpoint antiguo de soluciones cuando se activa el examen', async () => {
    const { agent, token, calls } = await harness();
    const res = await agent
      .post(`/api/training/quizzes/${id}/submit`)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send({ selectedIndex: 0 })
      .expect(409);
    expect(res.body).toMatchObject({ error: { code: 'FINAL_EXAM_REQUIRED' } });
    expect(calls).not.toHaveBeenCalled();
  });
});
