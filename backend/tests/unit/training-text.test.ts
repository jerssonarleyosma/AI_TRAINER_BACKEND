import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/errors/app-error.js';
import {
  chunkTrainingText,
  cleanExtractedText,
} from '../../src/utils/training-text.js';

describe('training text preparation', () => {
  it('cleans control characters and normalizes line endings', () => {
    const source = `${'Material formativo útil. '.repeat(20)}\u0000\r\nSiguiente sección.`;

    const result = cleanExtractedText(source);

    expect(result).not.toContain('\u0000');
    expect(result).not.toContain('\r');
    expect(result).toContain('\n');
  });

  it('rejects documents without enough readable text', () => {
    expect(() => cleanExtractedText('Muy corto.')).toThrow(AppError);
  });

  it('splits long text into bounded overlapping chunks', () => {
    const sentence = 'Contenido pedagógico verificable para formación. '.repeat(
      90,
    );
    const chunks = chunkTrainingText(sentence);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.content.length <= 3600)).toBe(true);
    expect(chunks[1]?.content).toContain(chunks[0]?.content.slice(-400));
  });
});
