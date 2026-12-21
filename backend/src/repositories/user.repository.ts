import type { Role } from '@prisma/client';
import { prisma } from '../lib/prisma.js';

export const publicUserSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const userRepository = {
  findByEmail(email: string) {
    return prisma.user.findUnique({ where: { email } });
  },

  findAuthById(id: string) {
    return prisma.user.findUnique({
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

  findPublicById(id: string) {
    return prisma.user.findUnique({
      where: { id },
      select: publicUserSelect,
    });
  },

  create(data: { email: string; name: string; passwordHash: string; role: Role }) {
    return prisma.user.create({
      data,
      select: publicUserSelect,
    });
  },

  updateRefreshToken(id: string, refreshTokenHash: string | null) {
    return prisma.user.update({
      where: { id },
      data: { refreshTokenHash },
      select: publicUserSelect,
    });
  },

  revokeSessions(id: string) {
    return prisma.user.update({
      where: { id },
      data: {
        refreshTokenHash: null,
        tokenVersion: { increment: 1 },
      },
    });
  },
};
