import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';
import { AppError } from '../lib/errors.js';
import { sha256Hex, timingSafeEqualHex } from '../lib/crypto.js';
import {
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../lib/jwt.js';
import { userRepository } from '../repositories/user.repository.js';
import { auditRepository } from '../repositories/audit.repository.js';
import type { LoginInput, RegisterInput } from '../validators/auth.validator.js';

const BCRYPT_SALT_ROUNDS = 12;
// Precomputed bcrypt digest used when login email is not found so response
// timing stays uniform and does not leak whether an account exists.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('operations-pilot-timing-equalizer', BCRYPT_SALT_ROUNDS);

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

async function issueTokensForUser(user: PublicUser, tokenVersion: number): Promise<AuthTokenResponse> {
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
  await userRepository.updateRefreshToken(user.id, refreshTokenHash);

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
    const user = await userRepository.create({
      email: input.email,
      name: input.name,
      passwordHash,
      role: Role.VIEWER,
    });

    await auditRepository.create({
      actorId: user.id,
      actorEmail: user.email,
      action: 'USER_REGISTERED',
      entityType: 'User',
      entityId: user.id,
      metadata: { role: user.role },
    });

    return issueTokensForUser(user, 0);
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
    const user = await userRepository.findAuthById(payload.sub);

    if (!user || !user.refreshTokenHash || user.tokenVersion !== payload.tokenVersion) {
      throw new AppError(401, 'UNAUTHORIZED', 'Refresh token has been revoked');
    }

    const presentedHash = sha256Hex(refreshToken);
    if (!timingSafeEqualHex(presentedHash, user.refreshTokenHash)) {
      // Token reuse detected (e.g., an old rotated token was replayed):
      // immediately revoke all active sessions and record a security audit event.
      await userRepository.revokeSessions(user.id);
      await auditRepository.create({
        actorId: user.id,
        actorEmail: user.email,
        action: 'REFRESH_TOKEN_REUSE_DETECTED',
        entityType: 'User',
        entityId: user.id,
        metadata: { reason: 'Presented refresh token did not match active rotated digest' },
      });
      throw new AppError(401, 'UNAUTHORIZED', 'Refresh token reuse detected; please sign in again');
    }

    const publicUser = await userRepository.findPublicById(user.id);
    if (!publicUser) {
      throw new AppError(401, 'UNAUTHORIZED', 'Account no longer exists');
    }

    // Rotate the refresh token on every exchange.
    return issueTokensForUser(publicUser, user.tokenVersion);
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
