import { z } from 'zod';
import { OrderStatus } from '@prisma/client';

export const orderItemInputSchema = z.object({
  productId: z.string().uuid('productId must be a valid UUID'),
  quantity: z.number().int().min(1, 'quantity must be at least 1').max(10_000),
});

export const createOrderSchema = z.object({
  items: z
    .array(orderItemInputSchema)
    .min(1, 'At least one line item is required')
    .max(50, 'Maximum 50 line items per order'),
  notes: z.string().trim().max(500).optional(),
});

export const idempotencyKeyHeaderSchema = z
  .string()
  .trim()
  .min(8, 'Idempotency-Key must be at least 8 characters')
  .max(128, 'Idempotency-Key must be at most 128 characters')
  .regex(
    /^[A-Za-z0-9._:-]+$/,
    'Idempotency-Key may only contain alphanumeric characters, dot, underscore, colon, and hyphen',
  );

export const listOrdersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  status: z.nativeEnum(OrderStatus).optional(),
});

export const updateOrderStatusSchema = z.object({
  status: z.enum([OrderStatus.CONFIRMED, OrderStatus.FULFILLED, OrderStatus.CANCELLED]),
  reason: z.string().trim().min(3).max(250).optional(),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
export type UpdateOrderStatusInput = z.infer<typeof updateOrderStatusSchema>;
