import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import type { DbClient } from './product.repository.js';

export const auditRepository = {
  create(
    data: {
      actorId: string | null;
      actorEmail: string;
      action: string;
      entityType: string;
      entityId: string;
      metadata: Prisma.InputJsonValue;
    },
    db: DbClient = prisma,
  ) {
    return db.auditLog.create({ data });
  },

  async findManyPaginated(params: {
    page: number;
    pageSize: number;
    action?: string;
    entityType?: string;
    actorEmail?: string;
  }) {
    const { page, pageSize, action, entityType, actorEmail } = params;
    const where: Prisma.AuditLogWhereInput = {
      ...(action ? { action: { equals: action, mode: 'insensitive' } } : {}),
      ...(entityType ? { entityType: { equals: entityType, mode: 'insensitive' } } : {}),
      ...(actorEmail ? { actorEmail: { contains: actorEmail, mode: 'insensitive' } } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.auditLog.count({ where }),
    ]);

    return { items, total };
  },

  findRecent(params: { limit: number; action?: string; entityType?: string }) {
    const where: Prisma.AuditLogWhereInput = {
      ...(params.action ? { action: { equals: params.action, mode: 'insensitive' } } : {}),
      ...(params.entityType
        ? { entityType: { equals: params.entityType, mode: 'insensitive' } }
        : {}),
    };
    return prisma.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: params.limit,
    });
  },
};
