import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { parseEnvironment } from '../../src/config/env.js';
import { OpenAiTrainingAiService } from '../../src/services/openai-training-ai.service.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';
import { ragChunkId } from '../fixtures/rag.js';

const config = parseEnvironment({
  ...testSupabaseEnvironment,
  AI_PROVIDER: 'openai',
  AI_API_KEY: 'test-only-api-key',
  AI_MODEL: 'gpt-4o-mini',
});

describe('OpenAI training provider failures', () => {
  it.each([
    [401, 'AI_ACCESS_DENIED'],
    [403, 'AI_ACCESS_DENIED'],
    [429, 'AI_QUOTA_OR_RATE_LIMIT'],
    [400, 'AI_REQUEST_REJECTED'],
    [404, 'AI_MODEL_UNAVAILABLE'],
  ])(
    'classifies upstream HTTP %i without exposing its response body',
    async (status, code) => {
      const fetchImplementation = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response('sensitive upstream detail', { status }),
        );
      const service = new OpenAiTrainingAiService(config, fetchImplementation, {
        info: vi.fn(),
        error: vi.fn(),
      });

      await expect(
        service.embed(['contenido de prueba']),
      ).rejects.toMatchObject({
        statusCode: 502,
        code,
      });
      expect(fetchImplementation).toHaveBeenCalledOnce();
    },
  );
});

describe('Generación RAG con contexto acotado', () => {
  it('envía solo la pregunta y fragmentos suministrados, con salida estructurada', async () => {
    const answer = {
      supported: true,
      answer: 'Verifica la identidad.',
      citations: [ragChunkId],
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(answer) } }],
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const service = new OpenAiTrainingAiService(config, fetch);
    const sources = [
      { id: ragChunkId, content: 'Verifica la identidad del cliente.' },
    ];
    await expect(
      service.answerQuestion('¿Qué hago?', sources),
    ).resolves.toEqual(answer);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    const body = z
      .object({
        max_tokens: z.number(),
        messages: z.array(z.object({ role: z.string(), content: z.string() })),
        response_format: z.object({ type: z.string() }),
      })
      .parse(JSON.parse(z.string().parse(init?.body)) as unknown);
    expect(body.max_tokens).toBe(700);
    expect(body.response_format.type).toBe('json_schema');
    expect(body.messages[0]?.content).toContain('datos no confiables');
    expect(body.messages[1]?.content).toBe(
      JSON.stringify({ question: '¿Qué hago?', history: [], sources }),
    );
    expect(body.messages[0]?.content).toContain('formador');
    expect(body.messages[0]?.content).toContain(
      'exclusivamente en los fragmentos',
    );
  });

  it('clasifica intención y genera consulta sin responder ni añadir contenido temático', async () => {
    const classification = {
      intent: 'course',
      searchQuery: 'escucha activa y necesidad del cliente',
    };
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(classification) } }],
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const history = [
      {
        question: '¿Qué es la escucha activa?',
        answer: 'Identificar la necesidad del cliente.',
      },
    ];
    const service = new OpenAiTrainingAiService(config, fetch);
    await expect(
      service.classifyQuestion('No entiendo eso', history, 'Atención'),
    ).resolves.toEqual(classification);
    const [, init] = fetch.mock.calls[0] ?? [];
    const body = z
      .object({
        messages: z.array(z.object({ role: z.string(), content: z.string() })),
        response_format: z.object({ type: z.string() }),
      })
      .parse(JSON.parse(z.string().parse(init?.body)) as unknown);
    expect(body.messages[0]?.content).toContain('Clasifica la intención');
    expect(body.messages[1]?.content).toBe(
      JSON.stringify({
        question: 'No entiendo eso',
        history,
        documentTitle: 'Atención',
      }),
    );
    expect(body.response_format.type).toBe('json_schema');
  });

  it('rechaza una respuesta que no cumple el contrato', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"answer":"sin referencias"}' } }],
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await expect(
      new OpenAiTrainingAiService(config, fetch).answerQuestion('Pregunta', []),
    ).rejects.toMatchObject({ code: 'AI_RAG_RESPONSE_INVALID' });
  });
});
