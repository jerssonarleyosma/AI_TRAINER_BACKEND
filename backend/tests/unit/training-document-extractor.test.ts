import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractTrainingText } from '../../src/utils/training-document-extractor.js';

describe('extracción con pdf-parse de producción, sin mocks del parser', () => {
  it('extrae texto de un PDF real usando el motor incluido en el paquete', async () => {
    // Fixture público de la versión fijada del parser; solo se lee en pruebas.
    const file = readFileSync(
      new URL(
        '../../node_modules/pdf-parse/test/data/01-valid.pdf',
        import.meta.url,
      ),
    );
    const text = await extractTrainingText(file, 'application/pdf');
    expect(text).toContain('Trace-based Just-in-Time Type Specialization');
  });

  it('mantiene la extracción de texto plano', async () => {
    await expect(
      extractTrainingText(Buffer.from('Entrenamiento de prueba'), 'text/plain'),
    ).resolves.toBe('Entrenamiento de prueba');
  });

  it('rechaza un PDF con firma inválida sin filtrar errores del parser', async () => {
    await expect(
      extractTrainingText(Buffer.from('No es un PDF'), 'application/pdf'),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'DOCUMENT_EXTRACTION_FAILED',
    });
  });
});
