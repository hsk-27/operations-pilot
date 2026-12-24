import multer from 'multer';
import path from 'node:path';
import { AppError } from '../lib/errors.js';

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024; // 5 MB

const EXPECTED_MIME_BY_EXT: Record<string, string> = {
  '.txt': 'text/plain',
  '.pdf': 'application/pdf',
};

const ALLOWED_MIME_TYPES = new Set(Object.values(EXPECTED_MIME_BY_EXT));

export function isAllowedUploadDescriptor(originalName: string, mimeType: string): boolean {
  const ext = path.extname(originalName).toLowerCase();
  const normalizedMime = mimeType.toLowerCase().split(';')[0]?.trim() ?? '';

  if (ext.length > 0) {
    const expectedMime = EXPECTED_MIME_BY_EXT[ext];
    // Strict extension-to-MIME pairing blocks spoofed uploads such as
    // `invoice.pdf` with `image/png` or `invoice.txt` with `application/pdf`.
    return Boolean(expectedMime && normalizedMime === expectedMime);
  }

  return ALLOWED_MIME_TYPES.has(normalizedMime);
}

export const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_DOCUMENT_BYTES,
    files: 1,
    fields: 5,
  },
  fileFilter: (_req, file, cb) => {
    if (!isAllowedUploadDescriptor(file.originalname, file.mimetype)) {
      cb(
        new AppError(
          400,
          'BAD_REQUEST',
          'Only .txt (text/plain) and .pdf (application/pdf) files with matching extension and MIME type are accepted',
        ),
      );
      return;
    }
    cb(null, true);
  },
});
