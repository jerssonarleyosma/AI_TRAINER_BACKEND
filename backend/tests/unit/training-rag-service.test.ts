import { describe, expect, it, vi } from 'vitest';
import { TrainingRagService } from '../../src/services/training-rag.service.js';
import { AppError } from '../../src/errors/app-error.js';
import { testIdentity } from '../fixtures/auth.js';
import {
  otherRagDocumentId,
  ragChunkId,
  ragDocumentId,
  ragEmbedding,
  ragMatch,
} from '../fixtures/rag.js';

const auth = { user: testIdentity().user, accessToken: 'verified-user-token' };
const question = '¿Qué debo hacer antes de modificar los datos?';

function harness() {
  const repository = {
    getDocument: vi.fn().mockResolvedValue({
      id: ragDocumentId,
      title: 'Manual de atención',
      status: 'published',
    }),
    match: vi.fn().mockResolvedValue([ragMatch()]),
  };
  const ai = {
    embed: vi.fn().mockResolvedValue([ragEmbedding()]),
    classifyQuestion: vi.fn().mockResolvedValue({
      intent: 'course',
      searchQuery: question,
    }),
    answerQuestion: vi.fn().mockResolvedValue({
      supported: true,
      answer: 'Debes verificar la identidad del cliente.',
      citations: [ragChunkId],
    }),
  };
  const roles = { getForUser: vi.fn().mockResolvedValue(['asesor']) };
  return {
    service: new TrainingRagService(repository, ai, roles),
    repository,
    ai,
    roles,
  };
}

describe('RAG limitado al documento y al usuario', () => {
  it('no paga por embeddings cuando el guard de examen bloquea la cuenta', async () => {
    const { repository, ai, roles } = harness();
    const guard = vi
      .fn()
      .mockRejectedValue(
        new AppError(409, 'EXAM_IN_PROGRESS', 'Chat bloqueado.'),
      );
    await expect(
      new TrainingRagService(repository, ai, roles, guard).ask(
        ragDocumentId,
        question,
        auth,
      ),
    ).rejects.toMatchObject({ code: 'EXAM_IN_PROGRESS' });
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it('descarta la respuesta si el examen empieza mientras OpenAI responde', async () => {
    const { repository, ai, roles } = harness();
    const guard = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(
        new AppError(409, 'EXAM_IN_PROGRESS', 'Chat bloqueado.'),
      );
    await expect(
      new TrainingRagService(repository, ai, roles, guard).ask(
        ragDocumentId,
        question,
        auth,
      ),
    ).rejects.toMatchObject({ code: 'EXAM_IN_PROGRESS' });
    expect(ai.answerQuestion).toHaveBeenCalledOnce();
  });
  it('autoriza antes de llamar a OpenAI y devuelve referencias del documento', async () => {
    const { service, repository, ai, roles } = harness();
    const result = await service.ask(ragDocumentId, question, auth);
    expect(roles.getForUser).toHaveBeenCalledExactlyOnceWith(
      auth.user.id,
      auth.accessToken,
    );
    expect(repository.getDocument).toHaveBeenCalledExactlyOnceWith(
      ragDocumentId,
      auth.accessToken,
    );
    expect(repository.getDocument.mock.invocationCallOrder[0]).toBeLessThan(
      ai.embed.mock.invocationCallOrder[0]!,
    );
    expect(ai.embed).toHaveBeenCalledExactlyOnceWith([question], 15000);
    expect(repository.match).toHaveBeenCalledExactlyOnceWith(
      ragDocumentId,
      ragEmbedding(),
      auth.accessToken,
    );
    expect(result).toMatchObject({
      status: 'answered',
      documentId: ragDocumentId,
      sources: [{ chunkId: ragChunkId, documentId: ragDocumentId }],
    });
    expect(JSON.stringify(result)).not.toContain(auth.accessToken);
    expect(result.sources[0]).not.toHaveProperty('embedding');
  });

  it('rechaza un rol ajeno antes de consultar el documento o pagar por IA', async () => {
    const { service, roles, repository, ai } = harness();
    roles.getForUser.mockResolvedValue(['user']);
    await expect(
      service.ask(ragDocumentId, question, auth),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expect(repository.getDocument).not.toHaveBeenCalled();
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it('un asesor no consulta material no publicado aunque una política permita leerlo', async () => {
    const { service, repository, ai } = harness();
    repository.getDocument.mockResolvedValue({
      id: ragDocumentId,
      title: 'Borrador',
      status: 'ready',
    });
    await expect(
      service.ask(ragDocumentId, question, auth),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it.each(['admin', 'formador'])(
    'permite al %s consultar un material ready',
    async (role) => {
      const { service, repository, roles } = harness();
      roles.getForUser.mockResolvedValue([role]);
      repository.getDocument.mockResolvedValue({
        id: ragDocumentId,
        title: 'Borrador listo',
        status: 'ready',
      });
      await expect(
        service.ask(ragDocumentId, question, auth),
      ).resolves.toMatchObject({
        status: 'answered',
      });
    },
  );

  it('ni el administrador consulta material que no terminó de procesarse', async () => {
    const { service, repository, ai, roles } = harness();
    roles.getForUser.mockResolvedValue(['admin']);
    repository.getDocument.mockResolvedValue({
      id: ragDocumentId,
      title: 'En proceso',
      status: 'processing',
    });
    await expect(
      service.ask(ragDocumentId, question, auth),
    ).rejects.toMatchObject({
      statusCode: 409,
    });
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it('si RLS no devuelve el documento, no llama a OpenAI', async () => {
    const { service, repository, ai } = harness();
    repository.getDocument.mockRejectedValue(
      new AppError(404, 'NOT_FOUND', 'No disponible'),
    );
    await expect(
      service.ask(ragDocumentId, question, auth),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(ai.embed).not.toHaveBeenCalled();
  });

  it.each([{ matches: [] }, { matches: [ragMatch({ similarity: 0.1 })] }])(
    'no genera una respuesta cuando no hay contexto relevante ($matches)',
    async ({ matches }) => {
      const { service, repository, ai } = harness();
      repository.match.mockResolvedValue(matches);
      const result = await service.ask(ragDocumentId, question, auth);
      expect(result.status).toBe('insufficient_context');
      expect(result.sources).toEqual([]);
      expect(ai.answerQuestion).not.toHaveBeenCalled();
    },
  );

  it('rechaza fragmentos de otro documento sin enviarlos al modelo', async () => {
    const { service, repository, ai } = harness();
    repository.match.mockResolvedValue([
      ragMatch({ document_id: otherRagDocumentId }),
    ]);
    await expect(
      service.ask(ragDocumentId, question, auth),
    ).rejects.toMatchObject({
      code: 'RAG_DATABASE_UNAVAILABLE',
    });
    expect(ai.answerQuestion).not.toHaveBeenCalled();
  });

  it('rechaza un embedding de dimensión incorrecta', async () => {
    const { service, ai, repository } = harness();
    ai.embed.mockResolvedValue([[1, 2]]);
    await expect(
      service.ask(ragDocumentId, question, auth),
    ).rejects.toMatchObject({
      code: 'AI_PROVIDER_ERROR',
    });
    expect(repository.match).not.toHaveBeenCalled();
  });

  it('limita contexto, fragmentos duplicados y tamaño de extractos devueltos', async () => {
    const { service, ai, repository } = harness();
    repository.match.mockResolvedValue([
      ragMatch({ content: 'x'.repeat(20000) }),
      ragMatch(),
    ]);
    const result = await service.ask(ragDocumentId, question, auth);
    expect(ai.answerQuestion).toHaveBeenCalledExactlyOnceWith(
      question,
      [{ id: ragChunkId, content: 'x'.repeat(3000) }],
      [],
      'course',
    );
    expect(result.sources[0]?.excerpt.length).toBe(500);
  });

  it('responde a un saludo con una síntesis recuperada del material', async () => {
    const { service, ai } = harness();
    ai.classifyQuestion.mockResolvedValue({
      intent: 'social',
      searchQuery: '',
    });
    const result = await service.ask(ragDocumentId, 'Hola', auth);
    expect(ai.embed).toHaveBeenCalledExactlyOnceWith(
      ['Manual de atención temas principales conceptos clave resumen'],
      15000,
    );
    expect(ai.answerQuestion).toHaveBeenCalledExactlyOnceWith(
      'Hola',
      [{ id: ragChunkId, content: ragMatch().content }],
      [],
      'social',
    );
    expect(result).toMatchObject({
      status: 'answered',
      sources: [{ chunkId: ragChunkId }],
    });
  });

  it('mantiene un saludo como respuesta social si los fragmentos no permiten resumir', async () => {
    const { service, ai } = harness();
    ai.classifyQuestion.mockResolvedValue({
      intent: 'social',
      searchQuery: '',
    });
    ai.answerQuestion.mockResolvedValue({
      supported: false,
      answer: 'No hay contexto suficiente.',
      citations: [],
    });
    const result = await service.ask(ragDocumentId, 'Hola', auth);
    expect(result.status).toBe('answered');
    expect(result.answer).toContain('Te doy la bienvenida');
    expect(result.sources).toEqual([]);
  });

  it('rechaza preguntas fuera del curso antes de consultar embeddings', async () => {
    const { service, ai, repository } = harness();
    ai.classifyQuestion.mockResolvedValue({
      intent: 'off_topic',
      searchQuery: '',
    });
    const result = await service.ask(
      ragDocumentId,
      '¿Quién es Michael Jackson?',
      auth,
    );
    expect(result).toMatchObject({
      status: 'redirected',
      sources: [],
    });
    expect(result.answer).toContain('material del curso seleccionado');
    expect(ai.embed).not.toHaveBeenCalled();
    expect(repository.match).not.toHaveBeenCalled();
  });

  it('usa historial reciente para clasificar y contextualizar una duda', async () => {
    const { service, ai } = harness();
    const history = [
      {
        question: '¿Qué es la escucha activa?',
        answer: 'Consiste en identificar la necesidad del cliente.',
      },
    ];
    ai.classifyQuestion.mockResolvedValue({
      intent: 'course',
      searchQuery: 'escucha activa identificar necesidad del cliente',
    });
    await service.ask(ragDocumentId, 'No entiendo eso', auth, history);
    expect(ai.classifyQuestion).toHaveBeenCalledExactlyOnceWith(
      'No entiendo eso',
      history,
      'Manual de atención',
    );
    expect(ai.embed).toHaveBeenCalledExactlyOnceWith(
      ['escucha activa identificar necesidad del cliente'],
      15000,
    );
    expect(ai.answerQuestion).toHaveBeenCalledExactlyOnceWith(
      'No entiendo eso',
      [{ id: ragChunkId, content: ragMatch().content }],
      history,
      'course',
    );
  });

  it('da la bienvenida sin estado de evidencia insuficiente si el material no tiene fragmentos', async () => {
    const { service, repository, ai } = harness();
    ai.classifyQuestion.mockResolvedValue({
      intent: 'social',
      searchQuery: '',
    });
    repository.match.mockResolvedValue([]);
    const response = await service.ask(ragDocumentId, 'Buenos días', auth);
    expect(response.status).toBe('answered');
    expect(response.answer).toContain('Te doy la bienvenida');
    expect(response.sources).toEqual([]);
    expect(ai.answerQuestion).not.toHaveBeenCalled();
  });

  it('una negativa del modelo sugiere secciones del material sin referencias', async () => {
    const { service, ai } = harness();
    ai.answerQuestion.mockResolvedValue({
      supported: false,
      answer: 'No hay evidencia.',
      citations: [],
    });
    const response = await service.ask(ragDocumentId, question, auth);
    expect(response.status).toBe('insufficient_context');
    expect(response.answer).toContain('Identidad del cliente');
    expect(response.sources).toEqual([]);
  });

  it.each([
    { citations: [] },
    { citations: ['30000000-0000-4000-8000-000000000099'] },
  ])(
    'rechaza referencias vacías o inventadas por el modelo',
    async ({ citations }) => {
      const { service, ai } = harness();
      ai.answerQuestion.mockResolvedValue({
        supported: true,
        answer: 'Respuesta inventada.',
        citations,
      });
      await expect(
        service.ask(ragDocumentId, question, auth),
      ).rejects.toMatchObject({
        code: 'AI_RAG_RESPONSE_INVALID',
      });
    },
  );
});
