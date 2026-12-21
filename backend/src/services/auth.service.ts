import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import { sha256Hex, timingSafeEqualHex } from '../lib/crypto.js';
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
// response timing stays uniform without adding synchronous hashing at startup.
const DUMMY_PASSWORD_HASH = '$2b$12$eK9KpUROo99GXT9N/R8cAu7IQ9h51UfxAhvQSHP8/GddtUvdKf2Mi';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthTokenResponse {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

async function issueTokensForUser(
  user: PublicUser,
  tokenVersion: number,
  db: DbClient = prisma,
): Promise<AuthTokenResponse> {
  const accessToken = signAccessToken({
    userId: user.id,
    email: user.email,
    role: user.role,
    tokenVersion,
  });
  const refreshToken = signRefreshToken({
    userId: user.id,
    tokenVersion,
  });

  // Store only a SHA-256 digest of the active refresh token (never the raw JWT)
  // so a database dump cannot be used to mint fresh access tokens.
  const refreshTokenHash = sha256Hex(refreshToken);
  await userRepository.updateRefreshToken(user.id, refreshTokenHash, db);

  return {
    user,
    accessToken,
    refreshToken,
  };
}

export const authService = {
  async register(input: RegisterInput): Promise<AuthTokenResponse> {
    const existing = await userRepository.findByEmail(input.email);
    if (existing) {
      throw new AppError(409, 'CONFLICT', 'An account with this email already exists');
    }

    const passwordHash = await bcrypt.hash(input.password, BCRYPT_SALT_ROUNDS);

    // Self-registration always assigns the least-privileged role (VIEWER).
    // Elevated roles (OPERATOR / ADMIN) must be provisioned administratively.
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

      return issueTokensForUser(user, 0, tx);
    });
  },

  async login(input: LoginInput): Promise<AuthTokenResponse> {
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

    return issueTokensForUser(publicUser, user.tokenVersion);
  },

  async refresh(refreshToken: string): Promise<AuthTokenResponse> {
    const payload = verifyRefreshToken(refreshToken);
    const presentedHash = sha256Hex(refreshToken);

    // Lock the User row while verifying and rotating so two concurrent refresh
    // requests using the same token serialize cleanly. On reuse detection, commit
    // the revocation + audit event before throwing 401 outside the transaction.
    const outcome = await prisma.$transaction<
      | { status: 'ok'; tokens: AuthTokenResponse }
      | { status: 'revoked' }
      | { status: 'reuse' }
    >(async (tx) => {
      const locked = await userRepository.lockByIdForUpdate(tx, payload.sub);
      const user = locked[0];

      if (!user || !user.refreshTokenHash || user.tokenVersion !== payload.tokenVersion) {
        return { status: 'revoked' };
      }

      if (!timingSafeEqualHex(presentedHash, user.refreshTokenHash)) {
        await userRepository.revokeSessions(user.id, tx);
        await auditRepository.create(
          {
            actorId: user.id,
            actorEmail: user.email,
            action: 'REFRESH_TOKEN_REUSE_DETECTED',
            entityType: 'User',
            entityId: user.id,
            metadata: { reason: 'Presented refresh token did not match active rotated digest' },
          },
          tx,
        );
        return { status: 'reuse' };
      }

      const publicUser: PublicUser = {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      };

      const tokens = await issueTokensForUser(publicUser, user.tokenVersion, tx);
      return { status: 'ok', tokens };
    });

    if (outcome.status === 'revoked') {
      throw new AppError(401, 'UNAUTHORIZED', 'Refresh token has been revoked');
    }
    if (outcome.status === 'reuse') {
      throw new AppError(401, 'UNAUTHORIZED', 'Refresh token reuse detected; please sign in again');
    }
    return outcome.tokens;
  },

  async logout(userId: string): Promise<void> {
    await userRepository.revokeSessions(userId);
  },

  async getProfile(userId: string): Promise<PublicUser> {
    const user = await userRepository.findPublicById(userId);
    if (!user) {
      throw new AppError(404, 'NOT_FOUND', 'User not found');
    }
    return user;
  },
};
