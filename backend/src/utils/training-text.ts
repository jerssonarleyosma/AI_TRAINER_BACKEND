import { AppError } from '../errors/app-error.js';

export type TextChunk = {
  chunkIndex: number;
  sectionTitle: string;
  content: string;
};

const CHUNK_CHARACTER_LIMIT = 3600;
const OVERLAP_CHARACTER_COUNT = 400;
const MAX_EXTRACTED_CHARACTERS = 120_000;

export function cleanExtractedText(input: string): string {
  const cleaned = input
    .replaceAll(String.fromCharCode(0), '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (cleaned.length < 300) {
    throw new AppError(
      422,
      'DOCUMENT_TEXT_UNREADABLE',
      'No se encontró suficiente texto legible en el documento.',
    );
  }
  if (cleaned.length > MAX_EXTRACTED_CHARACTERS) {
    throw new AppError(
      413,
      'DOCUMENT_TEXT_TOO_LARGE',
      'El contenido extraído supera el límite de procesamiento.',
    );
  }
  return cleaned;
}

function splitLongParagraph(paragraph: string): string[] {
  const sentences = paragraph.match(/[^.!?]+[.!?]+|[^.!?]+$/gu) ?? [paragraph];
  const pieces: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (trimmed.length > CHUNK_CHARACTER_LIMIT) {
      if (current) pieces.push(current);
      current = '';
      for (
        let offset = 0;
        offset < trimmed.length;
        offset += CHUNK_CHARACTER_LIMIT
      ) {
        pieces.push(
          trimmed.slice(offset, offset + CHUNK_CHARACTER_LIMIT).trim(),
        );
      }
      continue;
    }
    if (
      current.length + trimmed.length + 1 > CHUNK_CHARACTER_LIMIT &&
      current
    ) {
      pieces.push(current);
      current = trimmed;
    } else {
      current = current ? `${current} ${trimmed}` : trimmed;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

export function chunkTrainingText(text: string): TextChunk[] {
  const paragraphs = text
    .split(/\n{2,}/u)
    .map((value) => value.trim())
    .filter(Boolean);
  const chunks: TextChunk[] = [];
  let sectionTitle = 'Introducción';
  let current = '';

  const flush = () => {
    const value = current.trim();
    if (!value) return;
    chunks.push({
      chunkIndex: chunks.length,
      sectionTitle,
      content: value,
    });
    current = value.slice(-OVERLAP_CHARACTER_COUNT);
  };

  for (const paragraph of paragraphs) {
    const heading = paragraph.match(
      /^(?:#{1,6}\s+|(?:\d+(?:\.\d+)*[.)]?\s+))(.{2,140})$/u,
    );
    if (heading) {
      if (current.length > CHUNK_CHARACTER_LIMIT * 0.6) flush();
      sectionTitle = heading[1]?.trim() ?? sectionTitle;
      current = `${current}\n${paragraph}`.trim();
      continue;
    }

    for (const piece of splitLongParagraph(paragraph)) {
      if (
        current.length + piece.length + 2 > CHUNK_CHARACTER_LIMIT &&
        current
      ) {
        flush();
      }
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current.trim()) {
    chunks.push({
      chunkIndex: chunks.length,
      sectionTitle,
      content: current.trim(),
    });
  }
  return chunks;
}
