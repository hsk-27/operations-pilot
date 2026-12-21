import type { Request, Response, NextFunction } from 'express';
import type { Role } from '@prisma/client';
import { verifyAccessToken } from '../lib/jwt.js';
import { AppError } from '../lib/errors.js';
import { userRepository } from '../repositories/user.repository.js';

/**
 * Verifies the Bearer access token and re-loads the user's current role and
 * tokenVersion from PostgreSQL so revoked sessions or demoted roles take effect
 * immediately instead of waiting for JWT expiration.
 */
export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid Authorization header');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Bearer token is empty');
  }

  const payload = verifyAccessToken(token);
  const user = await userRepository.findAuthById(payload.sub);

  if (!user || user.tokenVersion !== payload.tokenVersion) {
    throw new AppError(401, 'UNAUTHORIZED', 'Session is no longer valid');
  }

  req.user = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    tokenVersion: user.tokenVersion,
  };

  next();
}

/**
 * Returns 401 if unauthenticated and 403 if authenticated with an insufficient
 * role, preserving accurate HTTP semantics for RBAC clients.
 */
export function requireRoles(...allowedRoles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required');
    }
    if (!allowedRoles.includes(req.user.role)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        `Role ${req.user.role} is not authorized to perform this action`,
      );
    }
    next();
  };
}

export function getAuthenticatedUser(req: Request): NonNullable<Request['user']> {
  if (!req.user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required');
  }
  return req.user;
}
