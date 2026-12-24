import type { Request, Response, NextFunction } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME, getCookie } from '../lib/cookies.js';
import { timingSafeEqualHex } from '../lib/crypto.js';

function extractRequestOrigin(req: Request): string | undefined {
  const origin = req.header('Origin');
  if (origin) {
    return origin;
  }
  const referer = req.header('Referer');
  if (referer) {
    try {
      return new URL(referer).origin;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Protects state-changing cookie-authenticated endpoints (/api/auth/refresh and
 * /api/auth/logout) against CSRF using two independent layers:
 * 1. Strict Origin/Referer allowlist check when the header is present.
 * 2. Double-submit cookie check requiring the X-CSRF-Token header to match the
 *    opspilot_csrf cookie in constant time.
 */
export function requireCsrfProtection(req: Request, _res: Response, next: NextFunction): void {
  const requestOrigin = extractRequestOrigin(req);
  if (requestOrigin && !env.ALLOWED_ORIGINS.includes(requestOrigin)) {
    throw new AppError(403, 'CSRF_REJECTED', 'Request origin is not permitted');
  }

  const csrfCookie = getCookie(req, CSRF_COOKIE_NAME);
  const csrfHeader = req.header(CSRF_HEADER_NAME);

  if (!csrfCookie || !csrfHeader || !timingSafeEqualHex(csrfCookie, csrfHeader)) {
    throw new AppError(403, 'CSRF_REJECTED', 'Missing or invalid CSRF token');
  }

  next();
}
