import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

const SAFE_REQUEST_ID_REGEX = /^[A-Za-z0-9._:-]{8,64}$/;

/**
 * Attaches a correlation ID to every request/response via `X-Request-Id` so
 * client error reports, server logs, and audit troubleshooting line up.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('X-Request-Id');
  const requestId =
    incoming && SAFE_REQUEST_ID_REGEX.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', requestId);
  next();
}
