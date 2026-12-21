import type { OrderStatus, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import type { DbClient } from './product.repository.js';

const orderInclude = {
  items: {
    orderBy: { skuSnapshot: 'asc' as const },
  },
  user: {
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
    },
  },
} as const;

export const orderRepository = {
  findById(id: string) {
    return prisma.order.findUnique({
      where: { id },
      include: orderInclude,
    });
  },

  findByOrderNumber(orderNumber: string) {
    return prisma.order.findUnique({
      where: { orderNumber },
      include: orderInclude,
    });
  },

  async findManyPaginated(params: {
    page: number;
    pageSize: number;
    userId?: string;
    status?: OrderStatus;
  }) {
    const { page, pageSize, userId, status } = params;
    const where: Prisma.OrderWhereInput = {
      ...(userId ? { userId } : {}),
      ...(status ? { status } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.order.findMany({
        where,
        include: orderInclude,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.order.count({ where }),
    ]);

    return { items, total };
  },

  createWithItems(
    tx: Prisma.TransactionClient,
    data: {
      orderNumber: string;
      userId: string;
      status: OrderStatus;
      totalCents: number;
      notes?: string;
      items: Array<{
        productId: string;
        skuSnapshot: string;
        nameSnapshot: string;
        quantity: number;
        unitPriceCents: number;
        lineTotalCents: number;
      }>;
    },
  ) {
    return tx.order.create({
      data: {
        orderNumber: data.orderNumber,
        userId: data.userId,
        status: data.status,
        totalCents: data.totalCents,
        notes: data.notes,
        items: {
          create: data.items,
        },
      },
      include: orderInclude,
    });
  },

  /**
   * Serializes concurrent requests that share the same (userId, idempotencyKey)
   * using a transaction-scoped PostgreSQL advisory lock. The lock releases
   * automatically when the transaction commits or rolls back.
   */
  async acquireIdempotencyLock(
    tx: Prisma.TransactionClient,
    userId: string,
    key: string,
  ): Promise<void> {
    const lockScope = `${userId}:${key}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockScope}, 0))`;
  },

  findIdempotencyKey(userId: string, key: string, db: DbClient = prisma) {
    return db.idempotencyKey.findUnique({
      where: {
        userId_key: { userId, key },
      },
    });
  },

  createIdempotencyKey(
    tx: Prisma.TransactionClient,
    data: {
      key: string;
      userId: string;
      requestHash: string;
      statusCode: number;
      responseBody: Prisma.InputJsonValue;
      orderId: string;
      expiresAt: Date;
    },
  ) {
    return tx.idempotencyKey.create({ data });
  },

  updateStatus(tx: Prisma.TransactionClient, orderId: string, status: OrderStatus) {
    return tx.order.update({
      where: { id: orderId },
      data: { status },
      include: orderInclude,
    });
  },
};
