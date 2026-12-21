import multer from 'multer';
import path from 'node:path';
import { AppError } from '../lib/errors.js';

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_EXTENSIONS = new Set(['.txt', '.pdf']);
const ALLOWED_MIME_TYPES = new Set(['text/plain', 'application/pdf']);

export const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_DOCUMENT_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const hasValidExt = ALLOWED_EXTENSIONS.has(ext);
    const hasValidMime = ALLOWED_MIME_TYPES.has(file.mimetype);

    // Reject spoofed mismatches (e.g. `.exe` sent with `text/plain`) and
    // require both extension (when present) and MIME type to match allowlists.
    if ((ext.length > 0 && !hasValidExt) || (!hasValidExt && !hasValidMime)) {
      cb(
        new AppError(
          400,
          'BAD_REQUEST',
          'Only .txt and .pdf files are accepted for document extraction',
        ),
      );
      return;
    }
    cb(null, true);
  },
});
