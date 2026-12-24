import path from 'node:path';
import { createRequire } from 'node:module';
import { AppError } from '../lib/errors.js';

interface PdfParseResult {
  text: string;
  numpages: number;
}

type PdfParseFn = (data: Uint8Array) => Promise<PdfParseResult>;

// Import pdf-parse's internal library entry directly to avoid the package's
// top-level index.js bug that reads a bundled sample PDF on import.
const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse/lib/pdf-parse.js') as PdfParseFn;

const MAX_EXTRACTED_CHARS = 50_000;
const PDF_PARSE_TIMEOUT_MS = 10_000;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName).replace(/[\u0000-\u001f\u007f]/g, '_').trim();
  return (base || 'uploaded-document').slice(0, 180);
}

async function parsePdfWithTimeout(buffer: Buffer): Promise<PdfParseResult> {
  // Pass a standalone unpooled Uint8Array copy: pdf-parse's bundled pdf.js v1.10.100
  // mishandles pooled Node Buffer views in modern Node.js runtimes.
  const isolatedBytes = Uint8Array.from(buffer);
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      pdfParse(isolatedBytes),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('PDF parse timeout')), PDF_PARSE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function extractTextFromUpload(file: Express.Multer.File): Promise<{
  text: string;
  fileName: string;
  mimeType: string;
  truncated: boolean;
}> {
  if (!file.buffer || file.buffer.length === 0) {
    throw new AppError(400, 'BAD_REQUEST', 'Uploaded file is empty');
  }

  const normalizedMime = file.mimetype.toLowerCase().split(';')[0]?.trim() ?? '';
  const ext = path.extname(file.originalname).toLowerCase();
  const isPdf = normalizedMime === 'application/pdf' || ext === '.pdf';

  let text = '';
  if (isPdf) {
    // Reject mismatched MIME/ext and verify actual PDF magic bytes before parsing.
    if (ext.length > 0 && ext !== '.pdf') {
      throw new AppError(400, 'BAD_REQUEST', 'PDF MIME type does not match file extension');
    }
    const header = file.buffer.subarray(0, 5).toString('ascii');
    if (header !== '%PDF-') {
      throw new AppError(400, 'BAD_REQUEST', 'Uploaded file is not a valid PDF document');
    }
    try {
      const parsed = await parsePdfWithTimeout(file.buffer);
      text = parsed.text.trim();
    } catch {
      throw new AppError(400, 'BAD_REQUEST', 'Failed to parse text from uploaded PDF file');
    }
  } else {
    if (file.buffer.includes(0)) {
      throw new AppError(400, 'BAD_REQUEST', 'Text upload contains binary null bytes');
    }
    try {
      text = utf8Decoder.decode(file.buffer).trim();
    } catch {
      throw new AppError(400, 'BAD_REQUEST', 'Text upload must be valid UTF-8');
    }
  }

  if (text.length < 10) {
    throw new AppError(
      400,
      'BAD_REQUEST',
      'Uploaded document contains insufficient extractable text (minimum 10 characters)',
    );
  }

  const truncated = text.length > MAX_EXTRACTED_CHARS;
  return {
    text: truncated ? text.slice(0, MAX_EXTRACTED_CHARS) : text,
    fileName: sanitizeFileName(file.originalname),
    mimeType: isPdf ? 'application/pdf' : 'text/plain',
    truncated,
  };
}
