import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';

function formatZodIssues(error: z.ZodError) {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

export function validateBody(schema: z.ZodTypeAny): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Request body validation failed',
        formatZodIssues(result.error),
      );
    }
    req.validatedBody = result.data;
    next();
  };
}

/**
 * In Express 5, `req.query` is a read-only getter and cannot be reassigned.
 * Store parsed/coerced query params on `req.validatedQuery` instead so
 * coercions (e.g. `?page=2` -> number `2`) and defaults are preserved.
 */
export function validateQuery(schema: z.ZodTypeAny): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Query parameter validation failed',
        formatZodIssues(result.error),
      );
    }
    req.validatedQuery = result.data;
    next();
  };
}

export function validateParams(schema: z.ZodTypeAny): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.params);
    if (!result.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Route parameter validation failed',
        formatZodIssues(result.error),
      );
    }
    req.validatedParams = result.data;
    next();
  };
}
