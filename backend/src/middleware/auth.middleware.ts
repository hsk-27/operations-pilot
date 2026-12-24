import type { Request, Response, NextFunction } from 'express';
import type { Role } from '@prisma/client';
import { verifyAccessToken } from '../lib/jwt.js';
import { AppError } from '../lib/errors.js';
import { userRepository } from '../repositories/user.repository.js';

/**
 * Verifies the Bearer access token and checks both the User's tokenVersion/role
 * and the backing Session row in PostgreSQL so per-device logouts, global
 * revocations, and role demotions take effect immediately.
 */
export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  const bearerMatch = authHeader ? /^Bearer\s+(.+)$/i.exec(authHeader) : null;
  const token = bearerMatch?.[1]?.trim();
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid Authorization header');
  }

  const payload = verifyAccessToken(token);
  const [user, session] = await Promise.all([
    userRepository.findAuthById(payload.sub),
    userRepository.findSessionById(payload.sid),
  ]);

  if (!user || user.tokenVersion !== payload.tokenVersion) {
    throw new AppError(401, 'UNAUTHORIZED', 'Session is no longer valid');
  }

  if (
    !session ||
    session.userId !== user.id ||
    session.revokedAt !== null ||
    session.expiresAt <= new Date()
  ) {
    throw new AppError(401, 'UNAUTHORIZED', 'Session has been revoked or expired');
  }

  req.user = {
    id: user.id,
    sessionId: session.id,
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
