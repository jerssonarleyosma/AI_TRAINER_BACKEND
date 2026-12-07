import { createRequire } from 'node:module';
import mammoth from 'mammoth';
import type parsePdf from 'pdf-parse';
import { AppError } from '../errors/app-error.js';
import type { CreateUploadInput } from '../schemas/training.schema.js';

const pdfParse = createRequire(import.meta.url)('pdf-parse') as typeof parsePdf;

export async function extractTrainingText(
  file: Buffer,
  mimeType: CreateUploadInput['mimeType'],
): Promise<string> {
  try {
    if (mimeType === 'application/pdf') {
      if (file.subarray(0, 5).toString('ascii') !== '%PDF-') {
        throw new Error('Invalid PDF signature');
      }
      const result = await pdfParse(file);
      return result.text;
    }

    if (
      mimeType ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      if (file.subarray(0, 2).toString('ascii') !== 'PK') {
        throw new Error('Invalid DOCX signature');
      }
      const result = await mammoth.extractRawText({ buffer: file });
      return result.value;
    }

    const text = new TextDecoder('utf-8', { fatal: true }).decode(file);
    return text;
  } catch {
    throw new AppError(
      422,
      'DOCUMENT_EXTRACTION_FAILED',
      'No se pudo extraer texto del archivo. Verifica que el formato sea válido.',
    );
  }
}
