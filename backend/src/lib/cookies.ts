import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { env } from '../config/env.js';

export const REFRESH_COOKIE_NAME = 'opspilot_refresh';
export const CSRF_COOKIE_NAME = 'opspilot_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

/**
 * Parses a standard HTTP Cookie header into a key/value map without external
 * middleware dependencies. Handles quoted values and '=' inside base64 tokens.
 */
export function parseCookies(headerValue: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!headerValue) {
    return cookies;
  }

  for (const part of headerValue.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) {
      continue;
    }
    const name = part.slice(0, eqIdx).trim();
    let val = part.slice(eqIdx + 1).trim();
    if (!name) {
      continue;
    }
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1);
    }
    try {
      cookies.set(name, decodeURIComponent(val));
    } catch {
      cookies.set(name, val);
    }
  }

  return cookies;
}

export function getCookie(req: Request, name: string): string | undefined {
  return parseCookies(req.headers.cookie).get(name);
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function parseDurationToMs(duration: string): number {
  const match = /^(\d+)(ms|s|m|h|d|w|y)$/.exec(duration);
  if (!match) {
    return 7 * 24 * 60 * 60 * 1000;
  }
  const value = Number(match[1]);
  const unit = match[2];
  switch (unit) {
    case 'ms':
      return value;
    case 's':
      return value * 1000;
    case 'm':
      return value * 60 * 1000;
    case 'h':
      return value * 60 * 60 * 1000;
    case 'd':
      return value * 24 * 60 * 60 * 1000;
    case 'w':
      return value * 7 * 24 * 60 * 60 * 1000;
    case 'y':
      return value * 365 * 24 * 60 * 60 * 1000;
    default:
      return 7 * 24 * 60 * 60 * 1000;
  }
}

export function setAuthCookies(res: Response, refreshToken: string, csrfToken: string): void {
  const maxAgeMs = parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN);

  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    // Restrict refresh cookie transmission strictly to auth endpoints.
    path: '/api/auth',
    maxAge: maxAgeMs,
  });

  // Readable double-submit CSRF token echoed in the X-CSRF-Token header.
  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/',
    maxAge: maxAgeMs,
  });
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/api/auth',
  });
  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    secure: env.COOKIE_SECURE,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/',
  });
}
