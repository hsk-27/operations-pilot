import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import { productRepository } from '../repositories/product.repository.js';
import { auditRepository } from '../repositories/audit.repository.js';
import type { AuthUser } from '../types/express.js';
import type {
  AdjustStockInput,
  CreateProductInput,
  ListProductsQuery,
} from '../validators/product.validator.js';

export const productService = {
  async list(query: ListProductsQuery) {
    const { items, total, summary } = await productRepository.findManyPaginated(query);
    return {
      items,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
      summary,
    };
  },

  async getById(id: string) {
    const product = await productRepository.findById(id);
    if (!product) {
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    }
    return product;
  },

  async create(input: CreateProductInput, actor: AuthUser) {
    const existing = await productRepository.findBySku(input.sku);
    if (existing) {
      throw new AppError(409, 'CONFLICT', `SKU ${input.sku} already exists`);
    }

    return prisma.$transaction(async (tx) => {
      const product = await productRepository.create(input, tx);
      await auditRepository.create(
        {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'PRODUCT_CREATED',
          entityType: 'Product',
          entityId: product.id,
          metadata: {
            sku: product.sku,
            initialStock: product.stock,
            unitPriceCents: product.unitPriceCents,
          },
        },
        tx,
      );
      return product;
    });
  },

  /**
   * Adjusts SKU stock atomically inside a transaction with a row-level lock
   * so concurrent adjustments and order checkouts cannot lose updates.
   */
  async adjustStock(productId: string, input: AdjustStockInput, actor: AuthUser) {
    return prisma.$transaction(async (tx) => {
      const locked = await productRepository.lockByIdsForUpdate(tx, [productId]);
      const product = locked[0];
      if (!product) {
        throw new AppError(404, 'NOT_FOUND', 'Product not found');
      }

      const newStock = product.stock + input.delta;
      if (newStock < 0) {
        throw new AppError(
          409,
          'INSUFFICIENT_STOCK',
          `Adjustment would result in negative stock for SKU ${product.sku}`,
          {
            sku: product.sku,
            currentStock: product.stock,
            delta: input.delta,
            resultingStock: newStock,
          },
        );
      }

      const updated = await productRepository.setStock(tx, product.id, newStock);

      await auditRepository.create(
        {
          actorId: actor.id,
          actorEmail: actor.email,
          action: 'STOCK_ADJUSTED',
          entityType: 'Product',
          entityId: product.id,
          metadata: {
            sku: product.sku,
            previousStock: product.stock,
            delta: input.delta,
            newStock,
            reason: input.reason,
          },
        },
        tx,
      );

      return updated;
    });
  },
};
