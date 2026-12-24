import type { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import type { DbClient } from './product.repository.js';

export const publicUserSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface LockedSessionRow {
  id: string;
  userId: string;
  refreshTokenHash: string;
  prevRefreshTokenHash: string | null;
  rotatedAt: Date | null;
  expiresAt: Date;
  revokedAt: Date | null;
}

export const userRepository = {
  findByEmail(email: string) {
    return prisma.user.findUnique({ where: { email } });
  },

  findAuthById(id: string, db: DbClient = prisma) {
    return db.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        tokenVersion: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  },

  findPublicById(id: string, db: DbClient = prisma) {
    return db.user.findUnique({
      where: { id },
      select: publicUserSelect,
    });
  },

  create(
    data: { email: string; name: string; passwordHash: string; role: Role },
    db: DbClient = prisma,
  ) {
    return db.user.create({
      data,
      select: publicUserSelect,
    });
  },

  createSession(
    data: {
      id: string;
      userId: string;
      refreshTokenHash: string;
      expiresAt: Date;
      userAgent?: string;
      ipAddress?: string;
    },
    db: DbClient = prisma,
  ) {
    return db.session.create({ data });
  },

  findSessionById(id: string, db: DbClient = prisma) {
    return db.session.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        expiresAt: true,
        revokedAt: true,
      },
    });
  },

  lockSessionByIdForUpdate(tx: Prisma.TransactionClient, id: string) {
    return tx.$queryRaw<LockedSessionRow[]>`
      SELECT id, "userId", "refreshTokenHash", "prevRefreshTokenHash", "rotatedAt", "expiresAt", "revokedAt"
      FROM "Session"
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
  },

  rotateSession(
    tx: Prisma.TransactionClient,
    id: string,
    data: {
      prevRefreshTokenHash: string;
      refreshTokenHash: string;
      rotatedAt: Date;
      expiresAt: Date;
    },
  ) {
    return tx.session.update({
      where: { id },
      data,
    });
  },

  revokeSession(id: string, db: DbClient = prisma) {
    return db.session.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  },

  async revokeAllUserSessions(id: string, db: DbClient = prisma) {
    await db.session.updateMany({
      where: { userId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return db.user.update({
      where: { id },
      data: { tokenVersion: { increment: 1 } },
    });
  },
};
