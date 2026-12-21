import type { Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { MulterError } from 'multer';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { isAppError, AppError } from '../lib/errors.js';

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, 'NOT_FOUND', `Route not found: ${req.method} ${req.originalUrl}`));
}

/**
 * Centralized Express 5 error handler. Native async rejections from route
 * handlers and middleware flow straight here without try/catch wrappers.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  // If headers were already sent (e.g., mid-way through an SSE stream), delegate
  // termination cleanly rather than crashing with ERR_HTTP_HEADERS_SENT.
  if (res.headersSent) {
    res.end();
    return;
  }

  let statusCode = 500;
  let code = 'INTERNAL_SERVER_ERROR';
  let message = 'An unexpected server error occurred';
  let details: unknown;

  if (isAppError(err)) {
    statusCode = err.statusCode;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err instanceof ZodError) {
    statusCode = 400;
    code = 'VALIDATION_ERROR';
    message = 'Validation failed';
    details = err.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
      code: issue.code,
    }));
  } else if (err instanceof MulterError) {
    statusCode = 400;
    code = 'BAD_REQUEST';
    message = `File upload error: ${err.message}`;
  } else if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      statusCode = 409;
      code = 'CONFLICT';
      message = 'A record with that unique value already exists';
      details = err.meta?.target;
    } else if (err.code === 'P2025') {
      statusCode = 404;
      code = 'NOT_FOUND';
      message = 'Requested record was not found';
    } else if (err.code === 'P2003') {
      statusCode = 400;
      code = 'BAD_REQUEST';
      message = 'Referenced record does not exist';
    } else {
      statusCode = 500;
      code = 'DATABASE_ERROR';
      message = 'Database request failed';
    }
  } else if (
    err instanceof SyntaxError &&
    'status' in err &&
    (err as { status?: number }).status === 400
  ) {
    statusCode = 400;
    code = 'BAD_REQUEST';
    message = 'Malformed JSON request body';
  } else if (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    (err as { type?: string }).type === 'entity.too.large'
  ) {
    statusCode = 413;
    code = 'BAD_REQUEST';
    message = 'JSON request body exceeds maximum allowed size (1 MB)';
  } else if (
    typeof err === 'object' &&
    err !== null &&
    'statusCode' in err &&
    'code' in err &&
    (err as { statusCode?: number }).statusCode === 404
  ) {
    statusCode = 404;
    code = 'NOT_FOUND';
    message = err instanceof Error ? err.message : 'Resource not found';
  } else if (env.NODE_ENV !== 'test') {
    console.error('[unhandled-error]', err);
  }

  const body: ErrorEnvelope = {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  };

  res.status(statusCode).json(body);
}
