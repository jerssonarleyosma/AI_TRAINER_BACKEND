import { describe, expect, it } from 'vitest';
import {
  createUploadSchema,
  quizUpdateSchema,
} from '../../src/schemas/training.schema.js';

const validUpload = {
  title: 'Prueba1',
  campaign: 'Claro',
  description: 'Ejemplo federico feo',
  fileName: 'Proceso de Matricula TEC ALIANZA.docx',
  mimeType:
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  fileSize: 7414222,
};

const validQuiz = {
  question: '¿Qué debe verificar el asesor?',
  options: ['La solicitud', 'El color del documento'],
  correctIndex: 0,
  explanation: 'El manual exige verificar la solicitud.',
  difficulty: 'basico',
};

describe('quizUpdateSchema', () => {
  it('accepts a complete review update', () => {
    expect(quizUpdateSchema.safeParse(validQuiz).success).toBe(true);
  });

  it('rejects a correct answer index outside the edited options', () => {
    expect(
      quizUpdateSchema.safeParse({ ...validQuiz, correctIndex: 2 }).success,
    ).toBe(false);
  });
});

describe('createUploadSchema', () => {
  it('accepts a DOCX filename with spaces and matching MIME type', () => {
    expect(createUploadSchema.safeParse(validUpload).success).toBe(true);
  });

  it.each(['../manual.docx', 'folder\\manual.docx', 'manual.docx\u0000'])(
    'rejects unsafe filename %s',
    (fileName) => {
      expect(
        createUploadSchema.safeParse({ ...validUpload, fileName }).success,
      ).toBe(false);
    },
  );
});
