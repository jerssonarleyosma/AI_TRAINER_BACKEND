// Códigos estáticos para diagnóstico: nunca contienen respuestas o texto fuente.
export const examQuestionRules = [
  'open_options_empty',
  'open_indices_empty',
  'open_reference_required',
  'open_rubric_required',
  'closed_options_count',
  'correct_indices_unique',
  'correct_index_in_options',
  'single_correct_index_count',
  'multiple_correct_indices_count',
  'true_false_correct_index_count',
  'true_false_options_order',
] as const;

export type ExamQuestionRule = (typeof examQuestionRules)[number];
