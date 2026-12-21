import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Role } from '@prisma/client';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { createProduct, createUserWithToken, resetDatabase } from './helpers.js';

describe('Auth, RBAC, IDOR, and Zod Validation', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('GET /health reports database connectivity and sets X-Request-Id header', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.database).toBe('up');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('returns 401 for unauthenticated access to protected routes', async () => {
    const res = await request(app).get('/api/products');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('registers a user as VIEWER, logs in, refreshes (rotating token), and revokes on logout', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      email: 'newuser@example.com',
      name: 'New User',
      password: 'StrongPassword1!',
      role: 'ADMIN', // must be ignored to prevent self-escalation
    });
    expect(reg.status).toBe(201);
    expect(reg.body.user.role).toBe(Role.VIEWER);
    expect(reg.body.user.passwordHash).toBeUndefined();

    const oldRefresh = reg.body.refreshToken as string;
    const refreshed = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: oldRefresh });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.accessToken).toBeTruthy();
    expect(refreshed.body.refreshToken).not.toBe(oldRefresh);

    // Replaying the rotated refresh token must fail, revoke active sessions,
    // and write a REFRESH_TOKEN_REUSE_DETECTED security audit entry.
    const replay = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: oldRefresh });
    expect(replay.status).toBe(401);

    const reuseAudit = await prisma.auditLog.findFirst({
      where: { action: 'REFRESH_TOKEN_REUSE_DETECTED' },
    });
    expect(reuseAudit).not.toBeNull();

    const meAfterRevoke = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${refreshed.body.accessToken as string}`);
    expect(meAfterRevoke.status).toBe(401);

    const login = await request(app).post('/api/auth/login').send({
      email: 'newuser@example.com',
      password: 'StrongPassword1!',
    });
    expect(login.status).toBe(200);

    const logout = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${login.body.accessToken as string}`);
    expect(logout.status).toBe(204);

    const meAfterLogout = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${login.body.accessToken as string}`);
    expect(meAfterLogout.status).toBe(401);
  });

  it('enforces RBAC: returns 403 when VIEWER accesses stock adjustment or audit logs', async () => {
    const { accessToken: viewerToken } = await createUserWithToken({
      email: 'viewer@test.local',
      role: Role.VIEWER,
    });
    const { accessToken: operatorToken } = await createUserWithToken({
      email: 'operator@test.local',
      role: Role.OPERATOR,
    });
    const product = await createProduct({ stock: 15 });

    const forbiddenStock = await request(app)
      .patch(`/api/products/${product.id}/stock`)
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ delta: 5, reason: 'Attempted unauthorized restock' });
    expect(forbiddenStock.status).toBe(403);
    expect(forbiddenStock.body.error.code).toBe('FORBIDDEN');

    const forbiddenAudit = await request(app)
      .get('/api/audit-logs')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(forbiddenAudit.status).toBe(403);
    expect(forbiddenAudit.body.error.code).toBe('FORBIDDEN');

    const allowedStock = await request(app)
      .patch(`/api/products/${product.id}/stock`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ delta: 5, reason: 'Authorized dock receipt' });
    expect(allowedStock.status).toBe(200);
    expect(allowedStock.body.product.stock).toBe(20);

    const allowedAudit = await request(app)
      .get('/api/audit-logs')
      .set('Authorization', `Bearer ${operatorToken}`);
    expect(allowedAudit.status).toBe(200);
    expect(allowedAudit.body.items.length).toBeGreaterThanOrEqual(1);
    expect(allowedAudit.body.items[0].action).toBe('STOCK_ADJUSTED');
  });

  it('prevents IDOR: VIEWER cannot read another user order and receives 403', async () => {
    const viewerA = await createUserWithToken({
      email: 'viewer-a@test.local',
      role: Role.VIEWER,
    });
    const viewerB = await createUserWithToken({
      email: 'viewer-b@test.local',
      role: Role.VIEWER,
    });
    const product = await createProduct({ stock: 10 });

    const created = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${viewerA.accessToken}`)
      .send({ items: [{ productId: product.id, quantity: 1 }] });
    expect(created.status).toBe(201);
    const orderId = created.body.order.id as string;

    const idorAttempt = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${viewerB.accessToken}`);
    expect(idorAttempt.status).toBe(403);
    expect(idorAttempt.body.error.code).toBe('FORBIDDEN');

    const listViewerB = await request(app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${viewerB.accessToken}`);
    expect(listViewerB.status).toBe(200);
    expect(listViewerB.body.items).toHaveLength(0);

    const forbiddenStatusChange = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${viewerA.accessToken}`)
      .send({ status: 'CANCELLED' });
    expect(forbiddenStatusChange.status).toBe(403);

    const extA = await request(app)
      .post('/api/ai/extract-document')
      .set('Authorization', `Bearer ${viewerA.accessToken}`)
      .send({ text: 'Vendor: Alpha Corp\nInvoice #: INV-101\nSKU-01 Qty: 1 $20.00\nTotal: $20.00' });
    expect(extA.status).toBe(201);

    const idorExtraction = await request(app)
      .get(`/api/ai/extractions/${extA.body.extraction.id as string}`)
      .set('Authorization', `Bearer ${viewerB.accessToken}`);
    expect(idorExtraction.status).toBe(403);
  });

  it('guards SKU creation and prevents negative stock via adjustments', async () => {
    const { accessToken: viewerToken } = await createUserWithToken({
      email: 'v-sku@test.local',
      role: Role.VIEWER,
    });
    const { accessToken: adminToken } = await createUserWithToken({
      email: 'a-sku@test.local',
      role: Role.ADMIN,
    });

    const forbiddenCreate = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ sku: 'NEW-SKU-01', name: 'Sensor', unitPriceCents: 1000, stock: 5 });
    expect(forbiddenCreate.status).toBe(403);

    const created = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sku: 'NEW-SKU-01', name: 'Sensor', unitPriceCents: 1000, stock: 5 });
    expect(created.status).toBe(201);

    const duplicate = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sku: 'NEW-SKU-01', name: 'Sensor Dup', unitPriceCents: 1000, stock: 2 });
    expect(duplicate.status).toBe(409);

    const negativeAdjust = await request(app)
      .patch(`/api/products/${created.body.product.id as string}/stock`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ delta: -10, reason: 'Over-deduction attempt' });
    expect(negativeAdjust.status).toBe(409);
    expect(negativeAdjust.body.error.code).toBe('INSUFFICIENT_STOCK');
  });

  it('returns 400 with consistent JSON shape on Zod validation failures', async () => {
    const { accessToken } = await createUserWithToken({
      email: 'admin@test.local',
      role: Role.ADMIN,
    });

    const badOrder = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ items: [{ productId: 'not-a-uuid', quantity: -3 }] });
    expect(badOrder.status).toBe(400);
    expect(badOrder.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(badOrder.body.error.details)).toBe(true);

    const badQuery = await request(app)
      .get('/api/products?page=0&pageSize=500')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(badQuery.status).toBe(400);
    expect(badQuery.body.error.code).toBe('VALIDATION_ERROR');

    const badParam = await request(app)
      .get('/api/orders/invalid-uuid')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(badParam.status).toBe(400);
    expect(badParam.body.error.code).toBe('VALIDATION_ERROR');
  });
});
