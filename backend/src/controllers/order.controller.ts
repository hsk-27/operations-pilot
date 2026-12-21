import type { Request, Response } from 'express';
import { orderService } from '../services/order.service.js';
import { getAuthenticatedUser } from '../middleware/auth.middleware.js';
import { AppError } from '../lib/errors.js';
import {
  idempotencyKeyHeaderSchema,
  type CreateOrderInput,
  type ListOrdersQuery,
  type UpdateOrderStatusInput,
} from '../validators/order.validator.js';

export const orderController = {
  async list(req: Request, res: Response): Promise<void> {
    const query = req.validatedQuery as ListOrdersQuery;
    const actor = getAuthenticatedUser(req);
    const result = await orderService.list(query, actor);
    res.status(200).json(result);
  },

  async getById(req: Request, res: Response): Promise<void> {
    const { id } = req.validatedParams as { id: string };
    const actor = getAuthenticatedUser(req);
    const order = await orderService.getById(id, actor);
    res.status(200).json({ order });
  },

  async updateStatus(req: Request, res: Response): Promise<void> {
    const { id } = req.validatedParams as { id: string };
    const input = req.validatedBody as UpdateOrderStatusInput;
    const actor = getAuthenticatedUser(req);
    const order = await orderService.updateStatus(id, input, actor);
    res.status(200).json({ order });
  },

  async create(req: Request, res: Response): Promise<void> {
    const input = req.validatedBody as CreateOrderInput;
    const actor = getAuthenticatedUser(req);

    const rawKey = req.header('Idempotency-Key');
    let idempotencyKey: string | undefined;
    if (rawKey !== undefined) {
      const parsedKey = idempotencyKeyHeaderSchema.safeParse(rawKey);
      if (!parsedKey.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Invalid Idempotency-Key header',
          parsedKey.error.issues.map((issue) => ({
            path: 'headers.Idempotency-Key',
            message: issue.message,
          })),
        );
      }
      idempotencyKey = parsedKey.data;
    }

    const result = await orderService.createOrder(input, actor, idempotencyKey);
    if (result.replayed) {
      res.setHeader('Idempotency-Replayed', 'true');
    }
    res.status(result.statusCode).json({ order: result.body });
  },
};
