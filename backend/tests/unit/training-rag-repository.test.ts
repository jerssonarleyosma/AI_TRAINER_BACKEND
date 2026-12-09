import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { parseEnvironment } from '../../src/config/env.js';
import { SupabaseTrainingRagRepository } from '../../src/repositories/training-rag.repository.js';
import { testSupabaseEnvironment } from '../fixtures/env.js';
import {
  otherRagDocumentId,
  ragDocumentId,
  ragEmbedding,
  ragMatch,
} from '../fixtures/rag.js';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Repositorio RAG: JWT de usuario y documento obligatorio', () => {
  it('pasa el filtro de documento y un límite fijo a la RPC', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(json([ragMatch()]));
    const repository = new SupabaseTrainingRagRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );
    await repository.match(
      ragDocumentId,
      ragEmbedding(),
      'verified-user-token',
    );
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(
      expect.stringContaining('/rest/v1/rpc/match_document_chunks'),
    );
    expect(new Headers(init?.headers).get('Authorization')).toBe(
      'Bearer verified-user-token',
    );
    expect(JSON.parse(z.string().parse(init?.body)) as unknown).toEqual({
      query_embedding: ragEmbedding(),
      match_count: 4,
      filter_document_id: ragDocumentId,
    });
  });

  it('rechaza un documento nulo antes de efectuar la solicitud', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const repository = new SupabaseTrainingRagRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );
    await expect(
      repository.match('', ragEmbedding(), 'token'),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falla cerrado si la RPC devuelve otro documento', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(json([ragMatch({ document_id: otherRagDocumentId })]));
    const repository = new SupabaseTrainingRagRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );
    await expect(
      repository.match(ragDocumentId, ragEmbedding(), 'token'),
    ).rejects.toMatchObject({
      code: 'RAG_DATABASE_UNAVAILABLE',
    });
  });

  it('no propaga detalles de errores SQL al cliente', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        json({ code: '42883', message: 'detalle privado de PostgreSQL' }, 400),
      );
    const repository = new SupabaseTrainingRagRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );
    await expect(
      repository.match(ragDocumentId, ragEmbedding(), 'token'),
    ).rejects.not.toThrow('privado');
  });

  it('lee la visibilidad del documento con el JWT validado', async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        json({ id: ragDocumentId, title: 'Manual', status: 'published' }),
      );
    const repository = new SupabaseTrainingRagRepository(
      parseEnvironment(testSupabaseEnvironment),
      fetch,
    );
    await repository.getDocument(ragDocumentId, 'verified-user-token');
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toEqual(expect.stringContaining(`id=eq.${ragDocumentId}`));
    expect(new Headers(init?.headers).get('Authorization')).toBe(
      'Bearer verified-user-token',
    );
  });
});
