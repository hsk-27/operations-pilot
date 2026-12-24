import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import { sha256Hex, timingSafeEqualHex } from '../lib/crypto.js';
import { generateCsrfToken, parseDurationToMs } from '../lib/cookies.js';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../lib/jwt.js';
import { userRepository } from '../repositories/user.repository.js';
import type { DbClient } from '../repositories/product.repository.js';
import { auditRepository } from '../repositories/audit.repository.js';
import type { LoginInput, RegisterInput } from '../validators/auth.validator.js';

const BCRYPT_SALT_ROUNDS = 12;
// Static precomputed $2b$12$ digest used when login email is not found so
// response timing stays uniform without synchronous hashing at startup.
const DUMMY_PASSWORD_HASH = '$2b$12$eK9KpUROo99GXT9N/R8cAu7IQ9h51UfxAhvQSHP8/GddtUvdKf2Mi';
// Bounded window to recognize a legitimate concurrent multi-tab refresh race
// WITHOUT handing out a duplicate token and WITHOUT falsely revoking the session.
const REFRESH_RACE_GRACE_MS = 5_000;

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: Date;
  updatedAt: Date;
}

export interface SessionMeta {
  userAgent?: string;
  ipAddress?: string;
}

export interface IssuedAuthSession {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  sessionId: string;
}

async function createSessionWithTokens(
  user: PublicUser,
  tokenVersion: number,
  meta: SessionMeta,
  db: DbClient = prisma,
): Promise<IssuedAuthSession> {
  const sessionId = crypto.randomUUID();
  const refreshToken = signRefreshToken({
    userId: user.id,
    sessionId,
    tokenVersion,
  });
  const accessToken = signAccessToken({
    userId: user.id,
    sessionId,
    email: user.email,
    role: user.role,
    tokenVersion,
  });
  const csrfToken = generateCsrfToken();

  await userRepository.createSession(
    {
      id: sessionId,
      userId: user.id,
      refreshTokenHash: sha256Hex(refreshToken),
      expiresAt: new Date(Date.now() + parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN)),
      userAgent: meta.userAgent?.slice(0, 255),
      ipAddress: meta.ipAddress?.slice(0, 64),
    },
    db,
  );

  return {
    user,
    accessToken,
    refreshToken,
    csrfToken,
    sessionId,
  };
}

export const authService = {
  async register(input: RegisterInput, meta: SessionMeta = {}): Promise<IssuedAuthSession> {
    const existing = await userRepository.findByEmail(input.email);
    if (existing) {
      throw new AppError(409, 'CONFLICT', 'An account with this email already exists');
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_SALT_ROUNDS);

    // Self-registration always assigns the least-privileged role (VIEWER).
    return prisma.$transaction(async (tx) => {
      const user = await userRepository.create(
        {
          email: input.email,
          name: input.name,
          passwordHash,
          role: Role.VIEWER,
        },
        tx,
      );

      await auditRepository.create(
        {
          actorId: user.id,
          actorEmail: user.email,
          action: 'USER_REGISTERED',
          entityType: 'User',
          entityId: user.id,
          metadata: { role: user.role },
        },
        tx,
      );

      return createSessionWithTokens(user, 0, meta, tx);
    });
  },

  async login(input: LoginInput, meta: SessionMeta = {}): Promise<IssuedAuthSession> {
    const user = await userRepository.findByEmail(input.email);
    const passwordMatches = await bcrypt.compare(
      input.password,
      user ? user.passwordHash : DUMMY_PASSWORD_HASH,
    );
    if (!user || !passwordMatches) {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid email or password');
    }

    const publicUser: PublicUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };

    return createSessionWithTokens(publicUser, user.tokenVersion, meta);
  },

  async refresh(refreshToken: string): Promise<IssuedAuthSession> {
    const payload = verifyRefreshToken(refreshToken);
    const presentedHash = sha256Hex(refreshToken);
    const now = new Date();

    // Lock the Session row while checking and rotating:
    // - Current token match -> rotate and issue fresh access/refresh/csrf tokens.
    // - Previous token within 5s grace -> concurrent multi-tab race; return 409
    //   REFRESH_IN_PROGRESS without issuing a token or revoking the session.
    // - Any other mismatch / late replay -> genuine reuse attack; revoke the
    //   session, append a hash-chained security audit event, COMMIT, then throw 401.
    const outcome = await prisma.$transaction<
      | { status: 'ok'; session: IssuedAuthSession }
      | { status: 'revoked' }
      | { status: 'grace_race' }
      | { status: 'reuse' }
    >(async (tx) => {
      const locked = await userRepository.lockSessionByIdForUpdate(tx, payload.sid);
      const session = locked[0];

      if (!session || session.userId !== payload.sub || session.revokedAt !== null || session.expiresAt <= now) {
        return { status: 'revoked' };
      }

      const user = await userRepository.findAuthById(payload.sub, tx);
      if (!user || user.tokenVersion !== payload.tokenVersion) {
        await userRepository.revokeSession(session.id, tx);
        return { status: 'revoked' };
      }

      if (!timingSafeEqualHex(presentedHash, session.refreshTokenHash)) {
        const withinGraceWindow =
          session.prevRefreshTokenHash !== null &&
          session.rotatedAt !== null &&
          now.getTime() - session.rotatedAt.getTime() <= REFRESH_RACE_GRACE_MS &&
          timingSafeEqualHex(presentedHash, session.prevRefreshTokenHash);

        if (withinGraceWindow) {
          return { status: 'grace_race' };
        }

        await userRepository.revokeSession(session.id, tx);
        await auditRepository.create(
          {
            actorId: user.id,
            actorEmail: user.email,
            action: 'REFRESH_TOKEN_REUSE_DETECTED',
            entityType: 'Session',
            entityId: session.id,
            metadata: { reason: 'Presented refresh token did not match active rotated digest' },
          },
          tx,
        );
        return { status: 'reuse' };
      }

      const newRefreshToken = signRefreshToken({
        userId: user.id,
        sessionId: session.id,
        tokenVersion: user.tokenVersion,
      });
      const newAccessToken = signAccessToken({
        userId: user.id,
        sessionId: session.id,
        email: user.email,
        role: user.role,
        tokenVersion: user.tokenVersion,
      });
      const csrfToken = generateCsrfToken();

      await userRepository.rotateSession(tx, session.id, {
        prevRefreshTokenHash: session.refreshTokenHash,
        refreshTokenHash: sha256Hex(newRefreshToken),
        rotatedAt: now,
        expiresAt: new Date(now.getTime() + parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN)),
      });

      const publicUser: PublicUser = {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      };

      return {
        status: 'ok',
        session: {
          user: publicUser,
          accessToken: newAccessToken,
          refreshToken: newRefreshToken,
          csrfToken,
          sessionId: session.id,
        },
      };
    });

    if (outcome.status === 'grace_race') {
      throw new AppError(
        409,
        'REFRESH_IN_PROGRESS',
        'A concurrent token refresh already rotated this session; retry using the latest cookie',
      );
    }
    if (outcome.status === 'revoked') {
      throw new AppError(401, 'UNAUTHORIZED', 'Refresh session has been revoked or expired');
    }
    if (outcome.status === 'reuse') {
      throw new AppError(401, 'UNAUTHORIZED', 'Refresh token reuse detected; please sign in again');
    }
    return outcome.session;
  },

  async logout(sessionId: string): Promise<void> {
    await userRepository.revokeSession(sessionId);
  },

  async logoutAll(userId: string): Promise<void> {
    await userRepository.revokeAllUserSessions(userId);
  },

  async getProfile(userId: string): Promise<PublicUser> {
    const user = await userRepository.findPublicById(userId);
    if (!user) {
      throw new AppError(404, 'NOT_FOUND', 'User not found');
    }
    return user;
  },
};
