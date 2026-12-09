import type { RagMatch } from '../../src/schemas/rag.schema.js';

export const ragDocumentId = '20000000-0000-4000-8000-000000000001';
export const otherRagDocumentId = '20000000-0000-4000-8000-000000000002';
export const ragChunkId = '30000000-0000-4000-8000-000000000001';

export function ragEmbedding(): number[] {
  return [1, ...Array<number>(1535).fill(0)];
}

export function ragMatch(overrides: Partial<RagMatch> = {}): RagMatch {
  return {
    id: ragChunkId,
    document_id: ragDocumentId,
    chunk_index: 0,
    section_title: 'Identidad del cliente',
    content: 'Antes de modificar datos, verifica la identidad del cliente.',
    similarity: 0.8,
    ...overrides,
  };
}
