import type {
  RagAnswer,
  RagMatch,
  RagModelAnswer,
} from '../schemas/rag.schema.js';
import type { AuthContext } from './session.js';

export interface RagRepository {
  getDocument(
    documentId: string,
    accessToken: string,
  ): Promise<{ id: string; title: string; status: string }>;
  match(
    documentId: string,
    embedding: number[],
    accessToken: string,
  ): Promise<RagMatch[]>;
}

export interface RagAiGateway {
  embed(chunks: string[], timeoutMs?: number): Promise<number[][]>;
  answerQuestion(
    question: string,
    sources: { id: string; content: string }[],
  ): Promise<RagModelAnswer>;
}

export interface RagResponder {
  ask(
    documentId: string,
    question: string,
    auth: AuthContext,
  ): Promise<RagAnswer>;
}
