import { Prisma, type PrismaClient } from '@prisma/client';
import { prisma } from '../lib/prisma.js';

export type DbClient = PrismaClient | Prisma.TransactionClient;

export interface LockedProductRow {
  id: string;
  sku: string;
  name: string;
  stock: number;
  unitPriceCents: number;
  version: number;
}

async function getInventorySummary() {
  const rows = await prisma.$queryRaw<
    Array<{
      totalSkus: bigint;
      lowStockCount: bigint;
      outOfStockCount: bigint;
      totalValueCents: bigint;
    }>
  >`
    SELECT
      COUNT(*)::bigint AS "totalSkus",
      COUNT(*) FILTER (WHERE stock <= "lowStockThreshold")::bigint AS "lowStockCount",
      COUNT(*) FILTER (WHERE stock = 0)::bigint AS "outOfStockCount",
      COALESCE(SUM(stock::bigint * "unitPriceCents"::bigint), 0)::bigint AS "totalValueCents"
    FROM "Product"
  `;
  const stats = rows[0];
  return {
    totalSkus: Number(stats?.totalSkus ?? 0n),
    lowStockCount: Number(stats?.lowStockCount ?? 0n),
    outOfStockCount: Number(stats?.outOfStockCount ?? 0n),
    totalValueCents: Number(stats?.totalValueCents ?? 0n),
  };
}

export const productRepository = {
  findById(id: string, db: DbClient = prisma) {
    return db.product.findUnique({ where: { id } });
  },

  findBySku(sku: string, db: DbClient = prisma) {
    return db.product.findUnique({ where: { sku } });
  },

  async findManyPaginated(params: {
    page: number;
    pageSize: number;
    search?: string;
    lowStockOnly?: boolean;
  }) {
    const { page, pageSize, search, lowStockOnly } = params;
    const skip = (page - 1) * pageSize;

    const searchWhere: Prisma.ProductWhereInput = search
      ? {
          OR: [
            { sku: { contains: search, mode: 'insensitive' } },
            { name: { contains: search, mode: 'insensitive' } },
            { description: { contains: search, mode: 'insensitive' } },
          ],
        }
      : {};

    if (!lowStockOnly) {
      const [items, total, summary] = await Promise.all([
        prisma.product.findMany({
          where: searchWhere,
          orderBy: { sku: 'asc' },
          skip,
          take: pageSize,
        }),
        prisma.product.count({ where: searchWhere }),
        getInventorySummary(),
      ]);

      return { items, total, summary };
    }

    // Column-to-column comparison (stock <= "lowStockThreshold") is expressed
    // cleanly in parameterized SQL since Prisma's where clause compares to literals.
    const pattern = search ? `%${search}%` : null;
    const [items, countRows, summary] = await Promise.all([
      prisma.$queryRaw<
        Array<{
          id: string;
          sku: string;
          name: string;
          description: string | null;
          unitPriceCents: number;
          stock: number;
          lowStockThreshold: number;
          version: number;
          createdAt: Date;
          updatedAt: Date;
        }>
      >`
        SELECT id, sku, name, description, "unitPriceCents", stock, "lowStockThreshold", version, "createdAt", "updatedAt"
        FROM "Product"
        WHERE stock <= "lowStockThreshold"
          AND (${pattern}::text IS NULL OR sku ILIKE ${pattern} OR name ILIKE ${pattern} OR COALESCE(description, '') ILIKE ${pattern})
        ORDER BY sku ASC
        LIMIT ${pageSize} OFFSET ${skip}
      `,
      prisma.$queryRaw<Array<{ count: bigint }>>`
        SELECT COUNT(*)::bigint AS count
        FROM "Product"
        WHERE stock <= "lowStockThreshold"
          AND (${pattern}::text IS NULL OR sku ILIKE ${pattern} OR name ILIKE ${pattern} OR COALESCE(description, '') ILIKE ${pattern})
      `,
      getInventorySummary(),
    ]);

    return {
      items,
      total: Number(countRows[0]?.count ?? 0n),
      summary,
    };
  },

  findLowStock(params: { threshold?: number; limit: number }) {
    if (params.threshold !== undefined) {
      return prisma.product.findMany({
        where: { stock: { lte: params.threshold } },
        orderBy: [{ stock: 'asc' }, { sku: 'asc' }],
        take: params.limit,
      });
    }
    return prisma.$queryRaw<
      Array<{
        id: string;
        sku: string;
        name: string;
        stock: number;
        lowStockThreshold: number;
        unitPriceCents: number;
      }>
    >`
      SELECT id, sku, name, stock, "lowStockThreshold", "unitPriceCents"
      FROM "Product"
      WHERE stock <= "lowStockThreshold"
      ORDER BY stock ASC, sku ASC
      LIMIT ${params.limit}
    `;
  },

  create(
    data: {
      sku: string;
      name: string;
      description?: string;
      unitPriceCents: number;
      stock: number;
      lowStockThreshold: number;
    },
    db: DbClient = prisma,
  ) {
    return db.product.create({ data });
  },

  /**
   * Acquires row-level FOR UPDATE locks on products in deterministic sorted SKU
   * order. Locking in a globally consistent order prevents AB-BA deadlocks when
   * two concurrent checkouts touch the same SKUs in opposite request orders.
   */
  lockByIdsForUpdate(tx: Prisma.TransactionClient, productIds: string[]) {
    return tx.$queryRaw<LockedProductRow[]>`
      SELECT id, sku, name, stock, "unitPriceCents", version
      FROM "Product"
      WHERE id = ANY(${productIds}::uuid[])
      ORDER BY sku ASC
      FOR UPDATE
    `;
  },

  decrementStock(tx: Prisma.TransactionClient, productId: string, quantity: number) {
    return tx.product.update({
      where: { id: productId },
      data: {
        stock: { decrement: quantity },
        version: { increment: 1 },
      },
    });
  },

  incrementStock(tx: Prisma.TransactionClient, productId: string, quantity: number) {
    return tx.product.update({
      where: { id: productId },
      data: {
        stock: { increment: quantity },
        version: { increment: 1 },
      },
    });
  },

  setStock(tx: Prisma.TransactionClient, productId: string, newStock: number) {
    return tx.product.update({
      where: { id: productId },
      data: {
        stock: newStock,
        version: { increment: 1 },
      },
    });
  },
};
