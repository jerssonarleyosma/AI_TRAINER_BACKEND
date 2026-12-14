const codes = [
  'P0001',
  'P0002',
  '22023',
  '22P02',
  '23502',
  '23503',
  '23505',
  '23514',
  '42501',
  '42P01',
  '42703',
  '42883',
  '57014',
  'PGRST000',
  'PGRST001',
  'PGRST002',
  'PGRST116',
  'PGRST202',
  'PGRST203',
  'PGRST204',
  'PGRST301',
  'PGRST302',
] as const;
const reasons = [
  'FINAL_EXAM_REQUIRED',
  'EXAMS_DISABLED',
  'INVALID_INGESTION',
  'INVALID_QUESTION',
  'MATERIAL_NOT_FOUND',
  'ACCESS_DENIED',
  'EXAM_IN_PROGRESS',
] as const;

export type TrainingDatabaseCode = (typeof codes)[number] | 'UNCLASSIFIED';
export type TrainingDatabaseReason = (typeof reasons)[number] | 'OTHER';
export type TrainingDatabaseStage =
  | 'start_processing'
  | 'processing_validation'
  | 'replace_ingestion'
  | 'mark_processing_error'
  | 'get_curriculum'
  | 'curriculum_validation';

// No devuelve detalles, hints, URLs, mensajes desconocidos ni datos del payload.
export function trainingDatabaseDiagnostic(error: unknown): {
  trainingDatabaseCode: TrainingDatabaseCode;
  trainingDatabaseReason: TrainingDatabaseReason;
} {
  const candidate = typeof error === 'object' && error !== null ? error : {};
  return {
    trainingDatabaseCode:
      codes.find((code) => 'code' in candidate && code === candidate.code) ??
      'UNCLASSIFIED',
    trainingDatabaseReason:
      reasons.find(
        (reason) => 'message' in candidate && reason === candidate.message,
      ) ?? 'OTHER',
  };
}
