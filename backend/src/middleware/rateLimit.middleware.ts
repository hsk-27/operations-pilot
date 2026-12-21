import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { env } from '../config/env.js';
import { AppError } from '../lib/errors.js';

interface RateLimitBucket {
  hits: number[];
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}

/**
 * Lightweight, dependency-free sliding-window rate limiter keyed by client IP.
 * Suitable for single-instance APIs; swap the Map for Redis in multi-replica deployments.
 * Skipped automatically when NODE_ENV=test so integration suites remain deterministic.
 */
const MAX_BUCKETS = 10_000;

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const buckets = new Map<string, RateLimitBucket>();

  function pruneExpired(cutoff: number): void {
    for (const [key, bucket] of buckets) {
      const recent = bucket.hits.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        buckets.delete(key);
      } else {
        bucket.hits = recent;
      }
    }
  }

  // Periodically evict stale buckets so memory stays bounded.
  const cleanupTimer = setInterval(() => {
    pruneExpired(Date.now() - options.windowMs);
  }, Math.max(options.windowMs, 60_000));
  cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (env.NODE_ENV === 'test') {
      next();
      return;
    }

    const now = Date.now();
    const cutoff = now - options.windowMs;
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const bucketKey = `${options.keyPrefix}:${ip}`;

    if (!buckets.has(bucketKey) && buckets.size >= MAX_BUCKETS) {
      pruneExpired(cutoff);
      if (buckets.size >= MAX_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) {
          buckets.delete(oldestKey);
        }
      }
    }

    const existing = buckets.get(bucketKey);
    const hits = existing ? existing.hits.filter((ts) => ts > cutoff) : [];

    res.setHeader('RateLimit-Limit', String(options.maxRequests));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, options.maxRequests - hits.length - 1)));

    if (hits.length >= options.maxRequests) {
      const oldest = hits[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.setHeader('RateLimit-Remaining', '0');
      throw new AppError(
        429,
        'TOO_MANY_REQUESTS',
        `Rate limit exceeded. Retry in ${retryAfterSeconds}s.`,
      );
    }

    hits.push(now);
    buckets.set(bucketKey, { hits });
    next();
  };
}
