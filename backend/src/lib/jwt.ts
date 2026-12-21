import crypto from 'node:crypto';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { z } from 'zod';
import { Role } from '@prisma/client';
import { env } from '../config/env.js';
import { AppError } from './errors.js';

const accessPayloadSchema = z.object({
  sub: z.string().uuid(),
  email: z.string().email(),
  role: z.nativeEnum(Role),
  tokenVersion: z.number().int().nonnegative(),
  typ: z.literal('access'),
});

const refreshPayloadSchema = z.object({
  sub: z.string().uuid(),
  tokenVersion: z.number().int().nonnegative(),
  // Unique per-token ID guarantees rotated refresh tokens differ even when
  // issued within the same Unix second (JWT `iat` has 1-second resolution).
  jti: z.string().uuid(),
  typ: z.literal('refresh'),
});

export type AccessTokenPayload = z.infer<typeof accessPayloadSchema>;
export type RefreshTokenPayload = z.infer<typeof refreshPayloadSchema>;

export function signAccessToken(input: {
  userId: string;
  email: string;
  role: Role;
  tokenVersion: number;
}): string {
  const payload: AccessTokenPayload = {
    sub: input.userId,
    email: input.email,
    role: input.role,
    tokenVersion: input.tokenVersion,
    typ: 'access',
  };
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN as SignOptions['expiresIn'],
    algorithm: 'HS256',
  });
}

export function signRefreshToken(input: {
  userId: string;
  tokenVersion: number;
}): string {
  const payload: RefreshTokenPayload = {
    sub: input.userId,
    tokenVersion: input.tokenVersion,
    jti: crypto.randomUUID(),
    typ: 'refresh',
  };
  return jwt.sign(payload, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRES_IN as SignOptions['expiresIn'],
    algorithm: 'HS256',
  });
}

function verifyWithSecret(token: string, secret: string): unknown {
  try {
    return jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch (err) {
    if (err instanceof jwt.TokenExpiredError) {
      throw new AppError(401, 'TOKEN_EXPIRED', 'Token has expired');
    }
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid authentication token');
  }
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  // Using separate secrets and an explicit `typ` claim prevents a refresh token
  // from ever being accepted as an access token (and vice versa).
  const raw = verifyWithSecret(token, env.JWT_ACCESS_SECRET);
  const parsed = accessPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid access token payload');
  }
  return parsed.data;
}

export function verifyRefreshToken(token: string): RefreshTokenPayload {
  const raw = verifyWithSecret(token, env.JWT_REFRESH_SECRET);
  const parsed = refreshPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid refresh token payload');
  }
  return parsed.data;
}
