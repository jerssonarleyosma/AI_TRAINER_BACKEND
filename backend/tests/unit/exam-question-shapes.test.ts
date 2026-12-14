import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  examQuestionJsonSchema,
  examQuestionSchema,
} from '../../src/schemas/exam.schema.js';
import { safeAiValidationIssues } from '../../src/utils/ai-diagnostic.js';

const single = {
  questionType: 'single_choice',
  question: 'Pregunta ficticia',
  options: ['A', 'B'],
  correctIndices: [0],
  referenceAnswer: '',
  rubric: '',
  explanation: 'Explicación ficticia',
  difficulty: 'basico',
  durationSeconds: 60,
};
const multiple = {
  ...single,
  questionType: 'multiple_choice',
  correctIndices: [0, 1],
};
const trueFalse = {
  ...single,
  questionType: 'true_false',
  options: ['Verdadero', 'Falso'],
};
const open = {
  ...single,
  questionType: 'open_text',
  options: [],
  correctIndices: [],
  referenceAnswer: 'Referencia ficticia',
  rubric: 'Criterio ficticio',
};
// Valida el JSON Schema saliente sin otra dependencia ni llamadas al proveedor.
// No demuestra que un modelo remoto concreto admita todos sus keywords.
const generationShape = z.fromJSONSchema(examQuestionJsonSchema);

describe('Variantes de generación y validación de preguntas', () => {
  it.each([single, multiple, trueFalse, open])(
    'acepta el tipo $questionType en ambos contratos',
    (definition) => {
      expect(examQuestionSchema.safeParse(definition).success).toBe(true);
      expect(
        generationShape.safeParse({ ...definition, lessonOrder: 1 }).success,
      ).toBe(true);
    },
  );

  it.each([
    [
      { ...single, correctIndices: [] },
      'single_correct_index_count',
      'correctIndices',
    ],
    [
      { ...single, correctIndices: [0, 1] },
      'single_correct_index_count',
      'correctIndices',
    ],
    [
      { ...multiple, correctIndices: [0] },
      'multiple_correct_indices_count',
      'correctIndices',
    ],
    [
      { ...multiple, correctIndices: [0, 0] },
      'correct_indices_unique',
      'correctIndices',
    ],
    [
      { ...single, correctIndices: [2] },
      'correct_index_in_options',
      'correctIndices',
    ],
    [{ ...single, options: ['A'] }, 'closed_options_count', 'options'],
    [
      { ...trueFalse, options: ['Falso', 'Verdadero'] },
      'true_false_options_order',
      'options',
    ],
    [
      { ...trueFalse, correctIndices: [] },
      'true_false_correct_index_count',
      'correctIndices',
    ],
    [{ ...open, options: ['A'] }, 'open_options_empty', 'options'],
    [{ ...open, correctIndices: [0] }, 'open_indices_empty', 'correctIndices'],
    [
      { ...open, referenceAnswer: '   ' },
      'open_reference_required',
      'referenceAnswer',
    ],
    [{ ...open, rubric: '' }, 'open_rubric_required', 'rubric'],
  ])(
    'diagnostica la regla %s sin modificar la entrada',
    (definition, rule, field) => {
      const before = structuredClone(definition);
      const result = examQuestionSchema.safeParse(definition);
      expect(result.success).toBe(false);
      if (result.success) throw new Error('Se esperaba fallo de validación');
      expect(safeAiValidationIssues(result.error.issues)).toContainEqual({
        field,
        code: 'custom',
        rule,
      });
      expect(definition).toEqual(before);
    },
  );

  it.each([
    { ...single, correctIndices: [] },
    { ...single, correctIndices: [0, 1] },
    { ...single, options: ['A'] },
    { ...multiple, correctIndices: [0] },
    { ...trueFalse, options: ['true', 'false'] },
    { ...trueFalse, correctIndices: [2] },
    { ...open, options: ['A'] },
    { ...open, correctIndices: [0] },
    { ...open, referenceAnswer: '' },
    { ...open, rubric: '' },
    { ...single, durationSeconds: 14 },
    { ...single, durationSeconds: 3601 },
    { ...single, durationSeconds: 20.5 },
    { ...single, question: '' },
  ])('el esquema enviado impide una forma incompatible: %#', (definition) => {
    expect(
      generationShape.safeParse({ ...definition, lessonOrder: 1 }).success,
    ).toBe(false);
    expect(examQuestionSchema.safeParse(definition).success).toBe(false);
  });

  it.each([
    { ...multiple, correctIndices: [0, 0] },
    { ...single, correctIndices: [2] },
    { ...trueFalse, options: ['Falso', 'Verdadero'] },
    { ...open, referenceAnswer: '   ' },
  ])(
    'no confía solo en JSON Schema para reglas relacionales y trim: %#',
    (definition) => {
      expect(
        generationShape.safeParse({ ...definition, lessonOrder: 1 }).success,
      ).toBe(true);
      expect(examQuestionSchema.safeParse(definition).success).toBe(false);
    },
  );

  it('no permite correctIndex legacy ni lessonOrder fuera de rango en la generación nueva', () => {
    expect(
      generationShape.safeParse({ ...single, lessonOrder: 1, correctIndex: 0 })
        .success,
    ).toBe(false);
    expect(
      generationShape.safeParse({ ...single, lessonOrder: 9 }).success,
    ).toBe(false);
    expect(generationShape.safeParse(single).success).toBe(false);
  });
});
