import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Role } from '@prisma/client';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { CSRF_COOKIE_NAME, REFRESH_COOKIE_NAME } from '../src/lib/cookies.js';
import {
  buildCookieHeader,
  createProduct,
  createUserWithToken,
  extractSetCookies,
  resetDatabase,
} from './helpers.js';

describe('Auth, Sessions, CSRF, RBAC, IDOR, and Zod Validation', () => {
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

  it('returns uniform 401 on wrong password and unknown email', async () => {
    await createUserWithToken({
      email: 'exists@example.com',
      password: 'CorrectPassword1!',
      role: Role.VIEWER,
    });

    const wrongPwd = await request(app).post('/api/auth/login').send({
      email: 'exists@example.com',
      password: 'WrongPassword1!',
    });
    const unknownEmail = await request(app).post('/api/auth/login').send({
      email: 'nobody@example.com',
      password: 'WrongPassword1!',
    });

    expect(wrongPwd.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPwd.body.error.message).toBe(unknownEmail.body.error.message);
  });

  it('uses HttpOnly refresh cookie + CSRF double-submit, rotates tokens, detects late replay, and isolates per-device sessions', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      email: 'newuser@example.com',
      name: 'New User',
      password: 'StrongPassword1!',
      role: 'ADMIN', // must be ignored to prevent self-escalation
    });
    expect(reg.status).toBe(201);
    expect(reg.body.user.role).toBe(Role.VIEWER);
    expect(reg.body.user.passwordHash).toBeUndefined();
    expect(reg.body.refreshToken).toBeUndefined();
    expect(typeof reg.body.csrfToken).toBe('string');

    const rawSetCookies = reg.headers['set-cookie'] as string[] | undefined;
    expect(rawSetCookies).toBeDefined();
    const refreshSetCookie = rawSetCookies?.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
    expect(refreshSetCookie).toContain('HttpOnly');
    expect(refreshSetCookie).toContain('Path=/api/auth');
    expect(refreshSetCookie).toContain('SameSite=Lax');

    const regCookies = extractSetCookies(rawSetCookies);
    const oldRefresh = regCookies.get(REFRESH_COOKIE_NAME) ?? '';
    const regCsrf = regCookies.get(CSRF_COOKIE_NAME) ?? '';
    expect(oldRefresh.length).toBeGreaterThan(20);
    expect(regCsrf).toBe(reg.body.csrfToken);

    // CSRF defense: missing header, mismatched token, and disallowed Origin must all fail with 403.
    const missingCsrf = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', buildCookieHeader(oldRefresh, regCsrf));
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body.error.code).toBe('CSRF_REJECTED');

    const badOrigin = await request(app)
      .post('/api/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('Cookie', buildCookieHeader(oldRefresh, regCsrf))
      .set('X-CSRF-Token', regCsrf);
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.body.error.code).toBe('CSRF_REJECTED');

    // Valid refresh rotates cookie and returns fresh access + csrf tokens (no refreshToken in JSON).
    const refreshed = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', buildCookieHeader(oldRefresh, regCsrf))
      .set('X-CSRF-Token', regCsrf);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.accessToken).toBeTruthy();
    expect(refreshed.body.refreshToken).toBeUndefined();

    const refCookies = extractSetCookies(refreshed.headers['set-cookie']);
    const newRefresh = refCookies.get(REFRESH_COOKIE_NAME) ?? '';
    const newCsrf = refCookies.get(CSRF_COOKIE_NAME) ?? '';
    expect(newRefresh).not.toBe(oldRefresh);

    // Move rotatedAt past the 5s concurrent multi-tab grace window so replaying oldRefresh
    // represents a genuine token theft replay attack.
    await prisma.session.updateMany({
      where: { userId: reg.body.user.id as string },
      data: { rotatedAt: new Date(Date.now() - 10_000) },
    });

    const replay = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', buildCookieHeader(oldRefresh, newCsrf))
      .set('X-CSRF-Token', newCsrf);
    expect(replay.status).toBe(401);

    const reuseAudit = await prisma.auditLog.findFirst({
      where: { action: 'REFRESH_TOKEN_REUSE_DETECTED' },
    });
    expect(reuseAudit).not.toBeNull();

    const meAfterRevoke = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${refreshed.body.accessToken as string}`);
    expect(meAfterRevoke.status).toBe(401);

    // Per-device session isolation: log in from two devices, logout device 1, device 2 stays active.
    const device1 = await request(app).post('/api/auth/login').send({
      email: 'newuser@example.com',
      password: 'StrongPassword1!',
    });
    const device2 = await request(app).post('/api/auth/login').send({
      email: 'newuser@example.com',
      password: 'StrongPassword1!',
    });
    const d1Cookies = extractSetCookies(device1.headers['set-cookie']);
    const d2Cookies = extractSetCookies(device2.headers['set-cookie']);

    const logoutD1 = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${device1.body.accessToken as string}`)
      .set(
        'Cookie',
        buildCookieHeader(
          d1Cookies.get(REFRESH_COOKIE_NAME) ?? '',
          d1Cookies.get(CSRF_COOKIE_NAME) ?? '',
        ),
      )
      .set('X-CSRF-Token', d1Cookies.get(CSRF_COOKIE_NAME) ?? '');
    expect(logoutD1.status).toBe(204);

    const meD1 = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${device1.body.accessToken as string}`);
    expect(meD1.status).toBe(401);

    const meD2 = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${device2.body.accessToken as string}`);
    expect(meD2.status).toBe(200);

    // logout-all revokes device 2 as well.
    const logoutAll = await request(app)
      .post('/api/auth/logout-all')
      .set('Authorization', `Bearer ${device2.body.accessToken as string}`)
      .set(
        'Cookie',
        buildCookieHeader(
          d2Cookies.get(REFRESH_COOKIE_NAME) ?? '',
          d2Cookies.get(CSRF_COOKIE_NAME) ?? '',
        ),
      )
      .set('X-CSRF-Token', d2Cookies.get(CSRF_COOKIE_NAME) ?? '');
    expect(logoutAll.status).toBe(204);

    const meD2After = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${device2.body.accessToken as string}`);
    expect(meD2After.status).toBe(401);
  });

  it('enforces RBAC: returns 403 when VIEWER accesses stock adjustment, audit logs, or audit verification', async () => {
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

    const forbiddenVerify = await request(app)
      .get('/api/audit-logs/verify')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(forbiddenVerify.status).toBe(403);
    expect(forbiddenVerify.body.error.code).toBe('FORBIDDEN');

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
    expect(allowedAudit.body.items[0].sequenceNumber).toBe('1');

    const verifyRes = await request(app)
      .get('/api/audit-logs/verify')
      .set('Authorization', `Bearer ${operatorToken}`);
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.valid).toBe(true);
    expect(verifyRes.body.totalEvents).toBe(1);
  });

  it('prevents IDOR: VIEWER cannot read another user order or extraction and receives 403', async () => {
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
