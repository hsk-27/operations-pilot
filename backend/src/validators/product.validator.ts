import { z } from 'zod';

export const listProductsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
  search: z.string().trim().max(100).optional(),
  lowStockOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export const createProductSchema = z.object({
  sku: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{2,31}$/, 'SKU must be 3-32 uppercase alphanumeric, _ or - chars'),
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(500).optional(),
  unitPriceCents: z.number().int().min(1, 'unitPriceCents must be positive').max(100_000_000),
  stock: z.number().int().min(0, 'stock cannot be negative').max(1_000_000),
  lowStockThreshold: z.number().int().min(0).max(100_000).default(10),
});

export const adjustStockSchema = z.object({
  delta: z
    .number()
    .int('delta must be an integer')
    .refine((v) => v !== 0, 'delta cannot be zero')
    .refine((v) => Math.abs(v) <= 100_000, 'delta magnitude must be <= 100000'),
  reason: z.string().trim().min(3, 'Provide a brief reason for the stock adjustment').max(250),
});

export type ListProductsQuery = z.infer<typeof listProductsQuerySchema>;
export type CreateProductInput = z.infer<typeof createProductSchema>;
export type AdjustStockInput = z.infer<typeof adjustStockSchema>;
