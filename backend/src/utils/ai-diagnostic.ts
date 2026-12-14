import type { z } from 'zod';
import {
  examQuestionRules,
  type ExamQuestionRule,
} from '../schemas/exam-question-rules.js';

export type AiDiagnosticStage =
  | 'provider_transport_failed'
  | 'provider_http_rejected'
  | 'provider_json_invalid'
  | 'embeddings_request_failed'
  | 'embeddings_response_invalid'
  | 'embeddings_vector_invalid'
  | 'generation_response_invalid'
  | 'generation_refused'
  | 'generation_truncated'
  | 'generation_json_invalid'
  | 'generation_schema_invalid';

export interface AiValidationIssue {
  field: string;
  rule?: ExamQuestionRule;
  code:
    | 'invalid_type'
    | 'too_small'
    | 'too_big'
    | 'custom'
    | 'unrecognized_keys'
    | 'invalid_value'
    | 'invalid_format'
    | 'other';
}

// Nunca emitir mensajes de Zod, valores recibidos, keys desconocidas o paths
// arbitrarios: pueden contener texto del documento o de la respuesta del modelo.
const fields = new Set([
  'lessons',
  'quizzes',
  'lessonOrder',
  'title',
  'summary',
  'mentorScript',
  'keyPoints',
  'criticalErrors',
  'checkpointQuestion',
  'estimatedMinutes',
  'question',
  'options',
  'correctIndex',
  'expectedAnswer',
  'feedback',
  'explanation',
  'difficulty',
  'questionType',
  'correctIndices',
  'referenceAnswer',
  'rubric',
  'durationSeconds',
]);
const codes = new Set<AiValidationIssue['code']>([
  'invalid_type',
  'too_small',
  'too_big',
  'custom',
  'unrecognized_keys',
  'invalid_value',
  'invalid_format',
]);

export function safeAiValidationIssues(
  issues: readonly z.core.$ZodIssue[],
): AiValidationIssue[] {
  return issues.slice(0, 8).map((issue) => {
    const params: unknown = 'params' in issue ? issue.params : undefined;
    const rule =
      typeof params === 'object' && params !== null && 'rule' in params
        ? examQuestionRules.find((allowed) => allowed === params.rule)
        : undefined;
    return {
      field:
        issue.path.length === 0
          ? 'material'
          : issue.path
              .slice(0, 6)
              .map((part) =>
                typeof part === 'number'
                  ? Number.isInteger(part) && part >= 0 && part <= 50
                    ? String(part)
                    : '*'
                  : typeof part === 'string' && fields.has(part)
                    ? part
                    : 'unknown',
              )
              .join('.'),
      code: codes.has(issue.code as AiValidationIssue['code'])
        ? (issue.code as AiValidationIssue['code'])
        : 'other',
      ...(rule ? { rule } : {}),
    };
  });
}
