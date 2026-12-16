import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { TrainingRagService } from '../../src/services/training-rag.service.js';
import { mockAuthGateway } from '../fixtures/auth.js';
import { TestSessionStore } from '../fixtures/session-store.js';
import {
  ragChunkId,
  ragDocumentId,
  ragEmbedding,
  ragMatch,
} from '../fixtures/rag.js';

const csrfSchema = z.object({ data: z.object({ csrfToken: z.string() }) });
const errorSchema = z.object({ error: z.object({ code: z.string() }) });
const path = `/api/training/documents/${ragDocumentId}/questions`;

async function harness(enabled = true) {
  vi.stubEnv('RAG_ENABLED', enabled ? 'true' : 'false');
  const gateway = mockAuthGateway();
  const roles = { getForUser: vi.fn().mockResolvedValue(['asesor']) };
  const repository = {
    getDocument: vi.fn().mockResolvedValue({
      id: ragDocumentId,
      title: 'Manual',
      status: 'published',
    }),
    match: vi.fn().mockResolvedValue([ragMatch()]),
  };
  const ai = {
    embed: vi.fn().mockResolvedValue([ragEmbedding()]),
    classifyQuestion: vi.fn().mockResolvedValue({
      intent: 'course',
      searchQuery: '¿Cómo valido la identidad?',
    }),
    answerQuestion: vi.fn().mockResolvedValue({
      supported: true,
      answer: 'Verifica la identidad del cliente.',
      citations: [ragChunkId],
    }),
  };
  const limiter = {
    consume: vi.fn().mockResolvedValue({ allowed: true, retryAfter: 60 }),
  };
  const app = createApp(
    { info: vi.fn(), error: vi.fn() },
    {
      authGateway: gateway,
      sessionGateway: gateway,
      sessionStore: new TestSessionStore(),
      userRoleReader: roles,
      ragService: new TrainingRagService(repository, ai, roles),
      ragRateLimiter: limiter,
    },
  );
  const agent = request.agent(app);
  const initial = csrfSchema.parse(
    (await agent.get('/api/auth/csrf').expect(200)).body,
  ).data.csrfToken;
  await agent
    .post('/api/auth/login')
    .set('Origin', 'http://localhost:3000')
    .set('X-CSRF-Token', initial)
    .send({ email: 'owner@example.test', password: 'test-only-passphrase' })
    .expect(200);
  const token = csrfSchema.parse(
    (await agent.get('/api/auth/csrf').expect(200)).body,
  ).data.csrfToken;
  const ask = (body: object = { question: '¿Cómo valido la identidad?' }) =>
    agent
      .post(path)
      .set('Origin', 'http://localhost:3000')
      .set('X-CSRF-Token', token)
      .send(body);
  return { app, agent, ai, repository, limiter, roles, token, ask };
}

afterEach(() => vi.unstubAllEnvs());

describe('POST preguntas de un curso', () => {
  it('devuelve respuesta y referencias sin exponer JWT ni embeddings', async () => {
    const { ask, limiter } = await harness();
    const response = await ask().expect(200);
    expect(response.body).toMatchObject({
      success: true,
      data: {
        documentId: ragDocumentId,
        status: 'answered',
        sources: [{ chunkId: ragChunkId }],
      },
    });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(limiter.consume).toHaveBeenCalledExactlyOnceWith(
      '00000000-0000-4000-8000-000000000002',
    );
    expect(response.text).not.toMatch(/accessToken|refreshToken|embedding/);
  });

  it('acepta y pasa historial reciente solo como contexto', async () => {
    const { ask, ai } = await harness();
    const history = [
      {
        question: '¿Qué es la escucha activa?',
        answer: 'Identificar la necesidad del cliente.',
      },
    ];
    await ask({ question: 'No entiendo eso', history }).expect(200);
    expect(ai.classifyQuestion).toHaveBeenCalledWith(
      'No entiendo eso',
      history,
      'Manual',
    );
  });

  it('permanece cerrado por configuración, sin llamar a IA ni al limitador', async () => {
    const { ask, ai, limiter } = await harness(false);
    const response = await ask().expect(503);
    expect(errorSchema.parse(response.body).error.code).toBe('RAG_NOT_READY');
    expect(ai.embed).not.toHaveBeenCalled();
    expect(limiter.consume).not.toHaveBeenCalled();
  });

  it('exige sesión', async () => {
    const { app, ai } = await harness();
    await request(app).post(path).send({ question: 'Pregunta' }).expect(401);
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it('rechaza Origin ajeno antes de gastar cuota', async () => {
    const { agent, token, ai, limiter } = await harness();
    await agent
      .post(path)
      .set('Origin', 'https://attacker.invalid')
      .set('X-CSRF-Token', token)
      .send({ question: 'Pregunta de prueba' })
      .expect(403);
    expect(limiter.consume).not.toHaveBeenCalled();
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it('exige CSRF', async () => {
    const { agent, ai } = await harness();
    await agent
      .post(path)
      .set('Origin', 'http://localhost:3000')
      .send({ question: 'Pregunta de prueba' })
      .expect(403);
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it.each([
    { question: '' },
    { question: 'x'.repeat(2001) },
    {
      question: 'Pregunta válida',
      history: [{ question: 'anterior', answer: '' }],
    },
    {
      question: 'Pregunta válida',
      history: Array.from({ length: 7 }, () => ({
        question: 'Pregunta anterior',
        answer: 'Respuesta anterior',
      })),
    },
    {
      question: 'Pregunta válida',
      context: 'Contexto inyectado por el cliente',
    },
    { question: 'Pregunta válida', documentId: ragDocumentId },
  ])('rechaza el body no permitido $question', async (body) => {
    const { ask, ai, limiter } = await harness();
    await ask(body).expect(422);
    expect(ai.embed).not.toHaveBeenCalled();
    expect(limiter.consume).not.toHaveBeenCalled();
  });

  it('rechaza un rol sin permiso antes de llamar a OpenAI', async () => {
    const { ask, roles, ai } = await harness();
    roles.getForUser.mockResolvedValue(['user']);
    await ask().expect(403);
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it('devuelve 429 con Retry-After sin llamar a OpenAI', async () => {
    const { ask, ai, limiter } = await harness();
    limiter.consume.mockResolvedValue({ allowed: false, retryAfter: 30 });
    const response = await ask().expect(429);
    expect(errorSchema.parse(response.body).error.code).toBe(
      'RAG_RATE_LIMITED',
    );
    expect(response.headers['retry-after']).toBe('30');
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it('no tiene fallback si falla el límite compartido', async () => {
    const { ask, ai, limiter } = await harness();
    limiter.consume.mockRejectedValue(new Error('Fallo de base'));
    const response = await ask().expect(503);
    expect(errorSchema.parse(response.body).error.code).toBe('RAG_UNAVAILABLE');
    expect(ai.embed).not.toHaveBeenCalled();
  });
});
