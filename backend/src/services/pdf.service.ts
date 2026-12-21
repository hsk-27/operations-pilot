import { createRequire } from 'node:module';
import { AppError } from '../lib/errors.js';

interface PdfParseResult {
  text: string;
  numpages: number;
}

type PdfParseFn = (buffer: Buffer) => Promise<PdfParseResult>;

// Import pdf-parse's internal library entry directly to avoid the package's
// top-level index.js bug that reads a bundled sample PDF on import.
const require = createRequire(import.meta.url);
const pdfParse = require('pdf-parse/lib/pdf-parse.js') as PdfParseFn;

export async function extractTextFromUpload(file: Express.Multer.File): Promise<{
  text: string;
  fileName: string;
  mimeType: string;
}> {
  const isPdf =
    file.mimetype === 'application/pdf' || file.originalname.toLowerCase().endsWith('.pdf');

  let text = '';
  if (isPdf) {
    // Verify the PDF magic header (%PDF-) before invoking the parser so renamed
    // non-PDF uploads fail fast with a clear 400 error.
    const header = file.buffer.subarray(0, 5).toString('ascii');
    if (header !== '%PDF-') {
      throw new AppError(400, 'BAD_REQUEST', 'Uploaded file is not a valid PDF document');
    }
    try {
      const parsed = await pdfParse(file.buffer);
      text = parsed.text.trim();
    } catch {
      throw new AppError(400, 'BAD_REQUEST', 'Failed to parse text from uploaded PDF file');
    }
  } else {
    text = file.buffer.toString('utf8').trim();
  }

  if (text.length < 10) {
    throw new AppError(
      400,
      'BAD_REQUEST',
      'Uploaded document contains insufficient extractable text (minimum 10 characters)',
    );
  }

  return {
    text: text.slice(0, 50_000),
    fileName: file.originalname,
    mimeType: isPdf ? 'application/pdf' : 'text/plain',
  };
}
