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

export interface LockedUserRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  tokenVersion: number;
  refreshTokenHash: string | null;
  createdAt: Date;
  updatedAt: Date;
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
        refreshTokenHash: true,
      },
    });
  },

  findPublicById(id: string, db: DbClient = prisma) {
    return db.user.findUnique({
      where: { id },
      select: publicUserSelect,
    });
  },

  lockByIdForUpdate(tx: Prisma.TransactionClient, id: string) {
    return tx.$queryRaw<LockedUserRow[]>`
      SELECT id, email, name, role, "tokenVersion", "refreshTokenHash", "createdAt", "updatedAt"
      FROM "User"
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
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

  updateRefreshToken(id: string, refreshTokenHash: string | null, db: DbClient = prisma) {
    return db.user.update({
      where: { id },
      data: { refreshTokenHash },
      select: publicUserSelect,
    });
  },

  revokeSessions(id: string, db: DbClient = prisma) {
    return db.user.update({
      where: { id },
      data: {
        refreshTokenHash: null,
        tokenVersion: { increment: 1 },
      },
    });
  },
};
