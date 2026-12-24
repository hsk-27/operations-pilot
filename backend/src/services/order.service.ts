import crypto from 'node:crypto';
import { OrderStatus, Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import { canonicalJson, sha256Hex } from '../lib/crypto.js';
import { productRepository } from '../repositories/product.repository.js';
import { orderRepository } from '../repositories/order.repository.js';
import { auditRepository } from '../repositories/audit.repository.js';
import type { AuthUser } from '../types/express.js';
import type {
  CreateOrderInput,
  ListOrdersQuery,
  UpdateOrderStatusInput,
} from '../validators/order.validator.js';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_PG_INT4 = 2_147_483_647;

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  [OrderStatus.PENDING]: [OrderStatus.CONFIRMED, OrderStatus.CANCELLED],
  [OrderStatus.CONFIRMED]: [OrderStatus.FULFILLED, OrderStatus.CANCELLED],
  [OrderStatus.FULFILLED]: [],
  [OrderStatus.CANCELLED]: [],
};

function generateOrderNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replaceAll('-', '');
  const randomPart = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `OP-${datePart}-${randomPart}`;
}

export interface CreateOrderResult {
  statusCode: number;
  body: unknown;
  replayed: boolean;
}

export const orderService = {
  /**
   * Lists orders scoped by RBAC: ADMIN/OPERATOR view all orders,
   * while VIEWER is strictly scoped to their own orders to prevent IDOR.
   */
  async list(query: ListOrdersQuery, actor: AuthUser) {
    const userIdFilter = actor.role === Role.VIEWER ? actor.id : undefined;
    const { items, total } = await orderRepository.findManyPaginated({
      page: query.page,
      pageSize: query.pageSize,
      status: query.status,
      userId: userIdFilter,
    });

    return {
      items,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  },

  async getById(orderId: string, actor: AuthUser) {
    const order = await orderRepository.findById(orderId);
    if (!order) {
      throw new AppError(404, 'NOT_FOUND', 'Order not found');
    }

    // Explicit ownership check prevents IDOR across VIEWER accounts.
    // Returns 403 (rather than 404) so RBAC authorization failures stay clear
    // and unambiguous for API consumers and audit monitoring.
    if (actor.role === Role.VIEWER && order.userId !== actor.id) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this order');
    }

    return order;
  },

  /**
   * Concurrency-safe, idempotent order checkout inside one PostgreSQL transaction.
   *
   * 1. If an Idempotency-Key header is provided, acquires a transaction-scoped
   *    advisory lock on (userId, key) so duplicate concurrent retries serialize
   *    cleanly instead of racing into a P2002 unique-constraint error.
   * 2. Locks all requested product rows using `ORDER BY sku ASC FOR UPDATE`
   *    so concurrent multi-SKU checkouts acquire locks in a single global order,
   *    eliminating AB-BA deadlocks and preventing overselling.
   * 3. Decrements stock, inserts Order + OrderItem snapshots using authoritative
   *    server-side unit prices, writes an append-only hash-chained AuditLog entry,
   *    and persists the IdempotencyKey response atomically.
   */
  async createOrder(
    input: CreateOrderInput,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<CreateOrderResult> {
    // Merge duplicate productIds in the same checkout payload before locking.
    const quantityByProductId = new Map<string, number>();
    for (const item of input.items) {
      quantityByProductId.set(
        item.productId,
        (quantityByProductId.get(item.productId) ?? 0) + item.quantity,
      );
    }

    const normalizedItems = Array.from(quantityByProductId.entries())
      .map(([productId, quantity]) => ({ productId, quantity }))
      .sort((a, b) => a.productId.localeCompare(b.productId));

    const requestHash = sha256Hex(
      canonicalJson({
        items: normalizedItems,
        notes: input.notes ?? null,
      }),
    );

    const productIds = normalizedItems.map((item) => item.productId);

    return prisma.$transaction(
      async (tx) => {
        if (idempotencyKey) {
          await orderRepository.acquireIdempotencyLock(tx, actor.id, idempotencyKey);

          const existingKey = await orderRepository.findIdempotencyKey(
            actor.id,
            idempotencyKey,
            tx,
          );

          if (existingKey && existingKey.expiresAt > new Date()) {
            if (existingKey.requestHash !== requestHash) {
              throw new AppError(
                409,
                'IDEMPOTENCY_KEY_REUSED',
                'Idempotency-Key was already used with a different request payload',
              );
            }
            return {
              statusCode: existingKey.statusCode,
              body: existingKey.responseBody,
              replayed: true,
            };
          }

          if (existingKey) {
            await tx.idempotencyKey.delete({ where: { id: existingKey.id } });
          }
        }

        const lockedProducts = await productRepository.lockByIdsForUpdate(tx, productIds);
        const lockedById = new Map(lockedProducts.map((p) => [p.id, p]));

        const missingIds = productIds.filter((id) => !lockedById.has(id));
        if (missingIds.length > 0) {
          throw new AppError(404, 'NOT_FOUND', 'One or more requested products do not exist', {
            missingProductIds: missingIds,
          });
        }

        const shortages: Array<{
          productId: string;
          sku: string;
          requested: number;
          available: number;
        }> = [];

        for (const reqItem of normalizedItems) {
          const product = lockedById.get(reqItem.productId);
          if (!product) {
            continue;
          }
          if (product.stock < reqItem.quantity) {
            shortages.push({
              productId: product.id,
              sku: product.sku,
              requested: reqItem.quantity,
              available: product.stock,
            });
          }
        }

        if (shortages.length > 0) {
          throw new AppError(
            409,
            'INSUFFICIENT_STOCK',
            'Insufficient stock for one or more requested items',
            { shortages },
          );
        }

        let totalCents = 0;
        const orderItemCreates: Array<{
          productId: string;
          skuSnapshot: string;
          nameSnapshot: string;
          quantity: number;
          unitPriceCents: number;
          lineTotalCents: number;
        }> = [];

        // Decrement in sorted SKU order (matching the lock acquisition order).
        for (const locked of lockedProducts) {
          const quantity = quantityByProductId.get(locked.id) ?? 0;
          await productRepository.decrementStock(tx, locked.id, quantity);

          const lineTotalCents = locked.unitPriceCents * quantity;
          if (lineTotalCents > MAX_PG_INT4 || totalCents + lineTotalCents > MAX_PG_INT4) {
            throw new AppError(
              400,
              'BAD_REQUEST',
              'Order total exceeds the maximum supported amount ($21,474,836.47)',
            );
          }
          totalCents += lineTotalCents;

          orderItemCreates.push({
            productId: locked.id,
            skuSnapshot: locked.sku,
            nameSnapshot: locked.name,
            quantity,
            unitPriceCents: locked.unitPriceCents,
            lineTotalCents,
          });
        }

        const order = await orderRepository.createWithItems(tx, {
          orderNumber: generateOrderNumber(),
          userId: actor.id,
          status: OrderStatus.CONFIRMED,
          totalCents,
          notes: input.notes,
          items: orderItemCreates,
        });

        await auditRepository.create(
          {
            actorId: actor.id,
            actorEmail: actor.email,
            action: 'ORDER_CREATED',
            entityType: 'Order',
            entityId: order.id,
            metadata: {
              orderNumber: order.orderNumber,
              totalCents: order.totalCents,
              itemCount: order.items.length,
              skus: order.items.map((item) => ({
                sku: item.skuSnapshot,
                quantity: item.quantity,
              })),
              idempotencyKeyUsed: Boolean(idempotencyKey),
            },
          },
          tx,
        );

        // Serialize dates to ISO strings so replayed idempotency responses
        // match the initial JSON response byte-for-byte.
        const responsePayload = JSON.parse(JSON.stringify(order)) as Prisma.InputJsonValue;

        if (idempotencyKey) {
          await orderRepository.createIdempotencyKey(tx, {
            key: idempotencyKey,
            userId: actor.id,
            requestHash,
            statusCode: 201,
            responseBody: responsePayload,
            orderId: order.id,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
          });
        }

        return {
          statusCode: 201,
          body: responsePayload,
          replayed: false,
        };
      },
      {
        maxWait: 5000,
        timeout: 10000,
      },
    );
  },

  /**
   * Transitions an order through the allowed lifecycle state machine.
   * When transitioning to CANCELLED, locks the order's product rows in sorted
   * SKU order and restores reserved stock atomically inside the same transaction.
   */
  async updateStatus(orderId: string, input: UpdateOrderStatusInput, actor: AuthUser) {
    return prisma.$transaction(
      async (tx) => {
        // Global lock hierarchy: lock Order row before Product rows (sorted by
        // sku ASC) so concurrent status updates and checkouts stay deadlock-free.
        const lockedOrders = await tx.$queryRaw<
          Array<{ id: string; orderNumber: string; status: OrderStatus }>
        >`
          SELECT id, "orderNumber", status
          FROM "Order"
          WHERE id = ${orderId}::uuid
          FOR UPDATE
        `;
        const current = lockedOrders[0];
        if (!current) {
          throw new AppError(404, 'NOT_FOUND', 'Order not found');
        }

        const allowedNext = ALLOWED_ORDER_TRANSITIONS[current.status];
        if (!allowedNext.includes(input.status)) {
          throw new AppError(
            409,
            'INVALID_STATE_TRANSITION',
            `Cannot transition order ${current.orderNumber} from ${current.status} to ${input.status}`,
            { from: current.status, to: input.status, allowedNext },
          );
        }

        const orderItems = await tx.orderItem.findMany({
          where: { orderId: current.id },
          orderBy: { skuSnapshot: 'asc' },
        });

        let stockRestored = false;
        if (input.status === OrderStatus.CANCELLED && orderItems.length > 0) {
          const productIds = orderItems.map((item) => item.productId);
          // Lock products in sorted SKU order matching checkout to avoid deadlocks.
          await productRepository.lockByIdsForUpdate(tx, productIds);
          for (const item of orderItems) {
            await productRepository.incrementStock(tx, item.productId, item.quantity);
          }
          stockRestored = true;
        }

        const updated = await orderRepository.updateStatus(tx, current.id, input.status);

        await auditRepository.create(
          {
            actorId: actor.id,
            actorEmail: actor.email,
            action: 'ORDER_STATUS_UPDATED',
            entityType: 'Order',
            entityId: updated.id,
            metadata: {
              orderNumber: updated.orderNumber,
              previousStatus: current.status,
              newStatus: updated.status,
              stockRestored,
              reason: input.reason ?? null,
            },
          },
          tx,
        );

        return updated;
      },
      { maxWait: 5000, timeout: 10000 },
    );
  },
};
