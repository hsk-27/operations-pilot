import { z } from 'zod';

export const extractedLineItemSchema = z.object({
  sku: z.string().trim().min(1, 'Line item SKU is required').max(64),
  qty: z.number().int().positive('Line item qty must be a positive integer'),
  unitPrice: z.number().nonnegative('Line item unitPrice cannot be negative'),
});

export const documentExtractionOutputSchema = z.object({
  vendor: z.string().trim().min(1, 'Vendor name is required').max(200),
  invoiceNumber: z.string().trim().min(1, 'Invoice number is required').max(120),
  lineItems: z
    .array(extractedLineItemSchema)
    .min(1, 'At least one extracted line item is required'),
  totalAmount: z.number().nonnegative('totalAmount cannot be negative'),
  flags: z.array(z.string().trim().min(1).max(200)).default([]),
});

export const extractDocumentBodySchema = z.object({
  text: z
    .string()
    .trim()
    .min(10, 'Document text must be at least 10 characters')
    .max(50_000, 'Document text exceeds 50,000 characters'),
  fileName: z.string().trim().max(255).optional(),
  mimeType: z.string().trim().max(100).optional(),
});

export const listExtractionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

export const opsAssistantRequestSchema = z.object({
  message: z.string().trim().min(1, 'Message is required').max(2000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'model']),
        text: z.string().trim().min(1).max(4000),
      }),
    )
    .max(20)
    .optional()
    .default([]),
});

// Strict Zod schemas for allowlisted AI tool arguments so malformed or
// prompt-injected model outputs can never reach Prisma queries unchecked.
export const getLowStockToolArgsSchema = z.object({
  threshold: z.number().int().min(0).max(10_000).optional(),
  limit: z.number().int().min(1).max(50).default(20),
});

export const getOrderStatusToolArgsSchema = z.object({
  orderNumber: z.string().trim().min(1).max(64).optional(),
  orderId: z.string().uuid().optional(),
});

export const getRecentAuditLogsToolArgsSchema = z.object({
  limit: z.number().int().min(1).max(50).default(10),
  action: z.string().trim().min(1).max(100).optional(),
  entityType: z.string().trim().min(1).max(100).optional(),
});

export type DocumentExtractionOutput = z.infer<typeof documentExtractionOutputSchema>;
export type ExtractDocumentBody = z.infer<typeof extractDocumentBodySchema>;
export type ListExtractionsQuery = z.infer<typeof listExtractionsQuerySchema>;
export type OpsAssistantRequest = z.infer<typeof opsAssistantRequestSchema>;
