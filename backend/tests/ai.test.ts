import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Role } from '@prisma/client';
import { app } from '../src/app.js';
import { env } from '../src/config/env.js';
import { geminiGateway } from '../src/lib/gemini.js';
import { prisma } from '../src/lib/prisma.js';
import { createProduct, createUserWithToken, resetDatabase } from './helpers.js';

describe('AI Document Extraction & Ops Assistant SSE', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (env as { GEMINI_MOCK_MODE: boolean }).GEMINI_MOCK_MODE = true;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('extracts structured JSON in mock mode, persists it, and appends mismatch flag', async () => {
    const { accessToken } = await createUserWithToken({
      email: 'ai-op@test.local',
      role: Role.OPERATOR,
    });

    const res = await request(app)
      .post('/api/ai/extract-document')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        fileName: 'inv-42.txt',
        text: [
          'Vendor: Northstar Automation',
          'Invoice #: INV-2026-0042',
          'RUSH shipping requested',
          'ACTU-LIN-04 Qty: 2 $100.00',
          'Total Amount: $250.00',
        ].join('\n'),
      });

    expect(res.status).toBe(201);
    expect(res.body.extraction.vendor).toBe('Northstar Automation');
    expect(res.body.extraction.invoiceNumber).toBe('INV-2026-0042');
    expect(res.body.extraction.lineItems).toEqual([
      { sku: 'ACTU-LIN-04', qty: 2, unitPrice: 100 },
    ]);
    expect(res.body.extraction.totalAmount).toBe(250);
    expect(res.body.extraction.flags).toContain('EXPEDITED_SHIPPING_REQUESTED');
    expect(
      res.body.extraction.flags.some((f: string) => f.includes('TOTAL_MISMATCH')),
    ).toBe(true);

    expect(await prisma.documentExtraction.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'DOCUMENT_EXTRACTED' } })).toBe(1);
  });

  it('rejects malformed Gemini JSON output via Zod validation and does not persist it', async () => {
    const { accessToken } = await createUserWithToken({
      email: 'ai-admin@test.local',
      role: Role.ADMIN,
    });

    // Switch mock flag off just for this test and mock the gateway directly.
    (env as { GEMINI_MOCK_MODE: boolean }).GEMINI_MOCK_MODE = false;
    vi.spyOn(geminiGateway, 'generateStructuredJson').mockResolvedValueOnce(
      JSON.stringify({
        vendor: 'Broken Vendor',
        invoiceNumber: 'INV-BAD-1',
        lineItems: [{ sku: 'BAD-01', qty: -5, unitPrice: 'free' }],
        totalAmount: -10,
      }),
    );

    const res = await request(app)
      .post('/api/ai/extract-document')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ text: 'Vendor: Broken Vendor\nInvoice #: INV-BAD-1\nInvalid test invoice' });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('AI_INVALID_OUTPUT');
    expect(Array.isArray(res.body.error.details)).toBe(true);
    expect(await prisma.documentExtraction.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'DOCUMENT_EXTRACTED' } })).toBe(0);
  });

  it('streams SSE events from ops-assistant and enforces RBAC on audit log tool', async () => {
    const { accessToken: viewerToken } = await createUserWithToken({
      email: 'ai-viewer@test.local',
      role: Role.VIEWER,
    });
    await createProduct({ sku: 'LOW-SKU-01', stock: 2, lowStockThreshold: 10 });

    const res = await request(app)
      .post('/api/ai/ops-assistant')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ message: 'Show low stock SKUs and recent audit logs' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.text).toContain('event: tool_call');
    expect(res.text).toContain('getLowStockProducts');
    expect(res.text).toContain('getRecentAuditLogs');
    expect(res.text).toContain('FORBIDDEN');
    expect(res.text).toContain('LOW-SKU-01');
    expect(res.text).toContain('event: done');
  });
});
