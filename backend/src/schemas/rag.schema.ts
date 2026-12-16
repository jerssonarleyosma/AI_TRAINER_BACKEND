import { z } from 'zod';

export const ragConversationTurnSchema = z
  .object({
    question: z.string().trim().min(3).max(2000),
    answer: z.string().trim().min(1).max(4000),
  })
  .strict();

export const ragQuestionSchema = z
  .object({
    question: z.string().trim().min(3).max(2000),
    history: z.array(ragConversationTurnSchema).max(6).default([]),
  })
  .strict();

export const ragDocumentParamsSchema = z.object({ id: z.uuid() }).strict();

export const ragMatchSchema = z.object({
  id: z.uuid(),
  document_id: z.uuid(),
  chunk_index: z.number().int().nonnegative(),
  section_title: z.string().max(2000).nullable(),
  content: z.string().min(1).max(20000),
  similarity: z.number().finite().min(-1).max(1),
});

export const ragModelAnswerSchema = z
  .object({
    supported: z.boolean(),
    answer: z.string().trim().min(1).max(4000),
    citations: z.array(z.uuid()).max(4),
  })
  .strict();

export const ragIntentSchema = z.enum(['social', 'course', 'off_topic']);

export const ragClassificationSchema = z
  .object({
    intent: ragIntentSchema,
    searchQuery: z.string().trim().max(500),
  })
  .strict();

export type RagMatch = z.infer<typeof ragMatchSchema>;
export type RagModelAnswer = z.infer<typeof ragModelAnswerSchema>;
export type RagConversationTurn = z.infer<typeof ragConversationTurnSchema>;
export type RagClassification = z.infer<typeof ragClassificationSchema>;

export interface RagAnswer {
  documentId: string;
  status: 'answered' | 'insufficient_context' | 'redirected';
  answer: string;
  sources: {
    chunkId: string;
    documentId: string;
    chunkIndex: number;
    sectionTitle: string | null;
    excerpt: string;
    similarity: number;
  }[];
}
