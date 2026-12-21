import { describe, expect, it } from 'vitest';
import { OrderStatus } from '@prisma/client';
import { canonicalJson, sha256Hex } from '../src/lib/crypto.js';
import { signAccessToken, signRefreshToken, verifyAccessToken, verifyRefreshToken } from '../src/lib/jwt.js';
import { AppError } from '../src/lib/errors.js';
import { buildMockExtractionJson } from '../src/services/ai.service.js';
import { ALLOWED_ORDER_TRANSITIONS } from '../src/services/order.service.js';
import { extractTextFromUpload } from '../src/services/pdf.service.js';
import { createRateLimiter } from '../src/middleware/rateLimit.middleware.js';
import { env } from '../src/config/env.js';
import type { Request, Response } from 'express';
import { createProductSchema } from '../src/validators/product.validator.js';
import {
  createOrderSchema,
  idempotencyKeyHeaderSchema,
  updateOrderStatusSchema,
} from '../src/validators/order.validator.js';
import { documentExtractionOutputSchema } from '../src/validators/ai.validator.js';

describe('Unit Tests (No Database Required)', () => {
  it('canonicalJson sorts object keys recursively and omits undefined properties', () => {
    const a = canonicalJson({ z: 1, a: { y: 2, x: undefined, b: 3 }, list: [1, undefined, { b: 1, a: 2 }] });
    const b = canonicalJson({ list: [1, undefined, { a: 2, b: 1 }], a: { b: 3, y: 2 }, z: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"b":3,"y":2},"list":[1,null,{"a":2,"b":1}],"z":1}');
    expect(sha256Hex(a)).toBe(sha256Hex(b));
  });

  it('JWT helpers enforce strict separation and unique jti on back-to-back refresh tokens', () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    const access = signAccessToken({ userId, email: 'a@b.com', role: 'ADMIN', tokenVersion: 2 });
    const refresh1 = signRefreshToken({ userId, tokenVersion: 2 });
    const refresh2 = signRefreshToken({ userId, tokenVersion: 2 });

    expect(verifyAccessToken(access).role).toBe('ADMIN');
    expect(verifyRefreshToken(refresh1).sub).toBe(userId);
    expect(refresh1).not.toBe(refresh2);
    expect(verifyRefreshToken(refresh1).jti).not.toBe(verifyRefreshToken(refresh2).jti);
    expect(() => verifyAccessToken(refresh1)).toThrow(AppError);
    expect(() => verifyRefreshToken(access)).toThrow(AppError);
  });

  it('buildMockExtractionJson extracts 3-part SKUs and ignores Subtotal in favor of Total Amount', () => {
    const raw = buildMockExtractionJson(
      [
        'Vendor: Meridian Precision Supply',
        'Invoice #: INV-2026-9912',
        'Expedited shipping requested',
        '- ACTU-LIN-04 Linear Actuator Qty: 2 $100.00',
        '- BEAR-CER-12 Ceramic Bearing Qty: 4 $25.00',
        'Subtotal: $300.00',
        'Total Amount: $320.00',
      ].join('\n'),
    );

    const parsed = documentExtractionOutputSchema.parse(JSON.parse(raw));
    expect(parsed.vendor).toBe('Meridian Precision Supply');
    expect(parsed.invoiceNumber).toBe('INV-2026-9912');
    expect(parsed.lineItems).toEqual([
      { sku: 'ACTU-LIN-04', qty: 2, unitPrice: 100 },
      { sku: 'BEAR-CER-12', qty: 4, unitPrice: 25 },
    ]);
    expect(parsed.totalAmount).toBe(320);
    expect(parsed.flags).toContain('EXPEDITED_SHIPPING_REQUESTED');
    expect(parsed.flags.some((f) => f.startsWith('TOTAL_MISMATCH:'))).toBe(true);
  });

  it('buildMockExtractionJson flags inferred invoice numbers when missing', () => {
    const raw = buildMockExtractionJson(
      'Vendor: Generic Parts\nPurchase Order for replacement stock\nSKU-01 Qty: 1 $50.00\nTotal: $50.00',
    );
    const parsed = documentExtractionOutputSchema.parse(JSON.parse(raw));
    expect(parsed.invoiceNumber).toBe('MOCK-INV-1001');
    expect(parsed.flags).toContain('INVOICE_NUMBER_INFERRED');
  });

  it('Zod validators enforce domain invariants cleanly', () => {
    expect(
      createProductSchema.safeParse({
        sku: 'actu-01',
        name: 'Actuator',
        unitPriceCents: 1000,
        stock: 5,
      }).success,
    ).toBe(true);
    expect(
      createProductSchema.safeParse({
        sku: '!',
        name: 'X',
        unitPriceCents: 0,
        stock: -1,
      }).success,
    ).toBe(false);

    expect(idempotencyKeyHeaderSchema.safeParse('ord-12345678').success).toBe(true);
    expect(idempotencyKeyHeaderSchema.safeParse('short').success).toBe(false);
    expect(idempotencyKeyHeaderSchema.safeParse('bad key with spaces').success).toBe(false);

    expect(createOrderSchema.safeParse({ items: [] }).success).toBe(false);
    expect(updateOrderStatusSchema.safeParse({ status: 'PENDING' }).success).toBe(false);
    expect(updateOrderStatusSchema.safeParse({ status: 'FULFILLED' }).success).toBe(true);
  });

  it('order status transition map keeps FULFILLED and CANCELLED terminal', () => {
    expect(ALLOWED_ORDER_TRANSITIONS[OrderStatus.PENDING]).toEqual([
      OrderStatus.CONFIRMED,
      OrderStatus.CANCELLED,
    ]);
    expect(ALLOWED_ORDER_TRANSITIONS[OrderStatus.CONFIRMED]).toEqual([
      OrderStatus.FULFILLED,
      OrderStatus.CANCELLED,
    ]);
    expect(ALLOWED_ORDER_TRANSITIONS[OrderStatus.FULFILLED]).toEqual([]);
    expect(ALLOWED_ORDER_TRANSITIONS[OrderStatus.CANCELLED]).toEqual([]);
  });

  it('extractTextFromUpload rejects spoofed PDFs missing %PDF- header and short text files', async () => {
    const fakePdf = {
      originalname: 'not-really.pdf',
      mimetype: 'application/pdf',
      buffer: Buffer.from('plain text masquerading as pdf'),
    } as Express.Multer.File;
    await expect(extractTextFromUpload(fakePdf)).rejects.toMatchObject({
      statusCode: 400,
      code: 'BAD_REQUEST',
    });

    const tinyTxt = {
      originalname: 'tiny.txt',
      mimetype: 'text/plain',
      buffer: Buffer.from('short'),
    } as Express.Multer.File;
    await expect(extractTextFromUpload(tinyTxt)).rejects.toMatchObject({
      statusCode: 400,
      code: 'BAD_REQUEST',
    });
  });

  it('createRateLimiter enforces sliding window limit outside NODE_ENV=test', () => {
    const mutableEnv = env as { NODE_ENV: 'development' | 'test' | 'production' };
    const originalEnv = mutableEnv.NODE_ENV;
    mutableEnv.NODE_ENV = 'development';

    try {
      const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2, keyPrefix: 'unit' });
      const headers = new Map<string, string>();
      const req = { ip: '127.0.0.99', socket: { remoteAddress: '127.0.0.99' } } as Request;
      const res = {
        setHeader(name: string, value: string) {
          headers.set(name, value);
          return this;
        },
      } as unknown as Response;

      let nextCalls = 0;
      const next = () => {
        nextCalls += 1;
      };

      limiter(req, res, next);
      limiter(req, res, next);
      expect(nextCalls).toBe(2);

      expect(() => limiter(req, res, next)).toThrow(AppError);
      expect(headers.get('RateLimit-Remaining')).toBe('0');
      expect(Number(headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    } finally {
      mutableEnv.NODE_ENV = originalEnv;
    }
  });
});
