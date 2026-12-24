import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Role } from '@prisma/client';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { createProduct, createUserWithToken, resetDatabase } from './helpers.js';

describe('Orders, Sessions & Stock: Idempotency and Concurrency Safety', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('replays identical order for duplicate Idempotency-Key, rejects payload mismatch, and scopes keys per user', async () => {
    const userA = await createUserWithToken({
      email: 'ops-a@test.local',
      role: Role.OPERATOR,
    });
    const userB = await createUserWithToken({
      email: 'ops-b@test.local',
      role: Role.OPERATOR,
    });
    const product = await createProduct({ sku: 'IDEMP-01', stock: 10, unitPriceCents: 1500 });
    const idempotencyKey = 'checkout-key-0001';

    const first = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ items: [{ productId: product.id, quantity: 3 }], notes: 'Retryable request' });
    expect(first.status).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();

    const replay = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ items: [{ productId: product.id, quantity: 3 }], notes: 'Retryable request' });
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.order.id).toBe(first.body.order.id);

    const mismatch = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userA.accessToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ items: [{ productId: product.id, quantity: 4 }], notes: 'Changed payload' });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // A different user using the exact same key creates their own distinct order.
    const userBOrder = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${userB.accessToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ items: [{ productId: product.id, quantity: 1 }], notes: 'User B own key' });
    expect(userBOrder.status).toBe(201);
    expect(userBOrder.headers['idempotency-replayed']).toBeUndefined();
    expect(userBOrder.body.order.id).not.toBe(first.body.order.id);

    const refreshedProduct = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(refreshedProduct.stock).toBe(6);

    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(2);

    const auditCount = await prisma.auditLog.count({ where: { action: 'ORDER_CREATED' } });
    expect(auditCount).toBe(2);
  });

  it('serializes simultaneous duplicate checkout requests using the same Idempotency-Key', async () => {
    const { accessToken } = await createUserWithToken({
      email: 'dup-race@test.local',
      role: Role.OPERATOR,
    });
    const product = await createProduct({ sku: 'DUP-RACE-01', stock: 10, unitPriceCents: 2000 });
    const key = 'simultaneous-dup-key-123';
    const payload = { items: [{ productId: product.id, quantity: 2 }], notes: 'Parallel retry' };

    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Idempotency-Key', key)
        .send(payload),
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Idempotency-Key', key)
        .send(payload),
    ]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r1.body.order.id).toBe(r2.body.order.id);

    const replayedFlags = [r1.headers['idempotency-replayed'], r2.headers['idempotency-replayed']];
    expect(replayedFlags.filter((v) => v === 'true')).toHaveLength(1);
    expect(await prisma.order.count()).toBe(1);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).stock).toBe(8);
  });

  it('prevents overselling when two concurrent checkouts race for the last units', async () => {
    const userA = await createUserWithToken({
      email: 'buyer-a@test.local',
      role: Role.OPERATOR,
    });
    const userB = await createUserWithToken({
      email: 'buyer-b@test.local',
      role: Role.OPERATOR,
    });
    const product = await createProduct({ sku: 'RACE-SKU-01', stock: 3, unitPriceCents: 4000 });

    const [resA, resB] = await Promise.all([
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userA.accessToken}`)
        .set('Idempotency-Key', 'race-order-buyer-a')
        .send({ items: [{ productId: product.id, quantity: 2 }] }),
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${userB.accessToken}`)
        .set('Idempotency-Key', 'race-order-buyer-b')
        .send({ items: [{ productId: product.id, quantity: 2 }] }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const failed = resA.status === 409 ? resA : resB;
    expect(failed.body.error.code).toBe('INSUFFICIENT_STOCK');

    const finalProduct = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(finalProduct.stock).toBe(1);
    expect(await prisma.order.count()).toBe(1);
  });

  it('serializes concurrent stock adjustment and checkout without lost updates', async () => {
    const { accessToken } = await createUserWithToken({
      email: 'adj-race@test.local',
      role: Role.OPERATOR,
    });
    const product = await createProduct({ sku: 'ADJ-RACE-01', stock: 10, unitPriceCents: 1200 });

    const [adjustRes, checkoutRes] = await Promise.all([
      request(app)
        .patch(`/api/products/${product.id}/stock`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ delta: 5, reason: 'Concurrent dock receipt' }),
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ items: [{ productId: product.id, quantity: 4 }] }),
    ]);

    expect(adjustRes.status).toBe(200);
    expect(checkoutRes.status).toBe(201);

    // 10 + 5 - 4 = 11 regardless of lock acquisition order.
    const finalProduct = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(finalProduct.stock).toBe(11);
  });

  it('handles opposite-order multi-SKU concurrent checkouts without deadlocking', async () => {
    const { accessToken } = await createUserWithToken({
      email: 'multi-sku@test.local',
      role: Role.OPERATOR,
    });
    const skuA = await createProduct({ sku: 'AAA-LOCK-01', stock: 5 });
    const skuZ = await createProduct({ sku: 'ZZZ-LOCK-02', stock: 5 });

    const [res1, res2] = await Promise.all([
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          items: [
            { productId: skuA.id, quantity: 2 },
            { productId: skuZ.id, quantity: 2 },
          ],
        }),
      request(app)
        .post('/api/orders')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          items: [
            { productId: skuZ.id, quantity: 2 },
            { productId: skuA.id, quantity: 2 },
          ],
        }),
    ]);

    expect(res1.status).toBe(201);
    expect(res2.status).toBe(201);

    const finalA = await prisma.product.findUniqueOrThrow({ where: { id: skuA.id } });
    const finalZ = await prisma.product.findUniqueOrThrow({ where: { id: skuZ.id } });
    expect(finalA.stock).toBe(1);
    expect(finalZ.stock).toBe(1);
  });

  it('returns 409 REFRESH_IN_PROGRESS for concurrent same-cookie refresh without falsely revoking the session', async () => {
    const user = await createUserWithToken({
      email: 'multitab@test.local',
      role: Role.VIEWER,
    });

    const [r1, r2] = await Promise.all([
      request(app)
        .post('/api/auth/refresh')
        .set('Cookie', user.cookieHeader)
        .set('X-CSRF-Token', user.csrfToken),
      request(app)
        .post('/api/auth/refresh')
        .set('Cookie', user.cookieHeader)
        .set('X-CSRF-Token', user.csrfToken),
    ]);

    const sorted = [r1, r2].sort((a, b) => a.status - b.status);
    expect(sorted[0]?.status).toBe(200);
    expect(sorted[1]?.status).toBe(409);
    expect(sorted[1]?.body.error.code).toBe('REFRESH_IN_PROGRESS');

    const newAccessToken = sorted[0]?.body.accessToken as string;
    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${newAccessToken}`);
    expect(me.status).toBe(200);

    const reuseEvent = await prisma.auditLog.findFirst({
      where: { action: 'REFRESH_TOKEN_REUSE_DETECTED' },
    });
    expect(reuseEvent).toBeNull();
  });

  it('transitions order status safely and restores stock exactly once on concurrent cancel', async () => {
    const { accessToken } = await createUserWithToken({
      email: 'lifecycle@test.local',
      role: Role.OPERATOR,
    });
    const product = await createProduct({ sku: 'CANCEL-01', stock: 10 });

    const created = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ items: [{ productId: product.id, quantity: 4 }] });
    expect(created.status).toBe(201);
    const orderId = created.body.order.id as string;

    const [c1, c2] = await Promise.all([
      request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ status: 'CANCELLED', reason: 'Duplicate cancel test' }),
      request(app)
        .patch(`/api/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ status: 'CANCELLED', reason: 'Duplicate cancel test' }),
    ]);

    expect([c1.status, c2.status].sort((a, b) => a - b)).toEqual([200, 409]);
    const conflict = c1.status === 409 ? c1 : c2;
    expect(conflict.body.error.code).toBe('INVALID_STATE_TRANSITION');

    const afterCancel = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(afterCancel.stock).toBe(10);

    const fulfillCancelled = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ status: 'FULFILLED' });
    expect(fulfillCancelled.status).toBe(409);
    expect(fulfillCancelled.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('enforces PostgreSQL CHECK constraints across stock, thresholds, and monetary values', async () => {
    const { user } = await createUserWithToken({
      email: 'check@test.local',
      role: Role.ADMIN,
    });
    const product = await createProduct({ sku: 'CHECK-01', stock: 2 });

    await expect(
      prisma.$executeRaw`UPDATE "Product" SET stock = -1 WHERE id = ${product.id}::uuid`,
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`UPDATE "Product" SET "lowStockThreshold" = -1 WHERE id = ${product.id}::uuid`,
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`
        INSERT INTO "Order" (id, "orderNumber", "userId", status, "totalCents", "updatedAt")
        VALUES (gen_random_uuid(), 'OP-BAD-TOTAL', ${user.id}::uuid, 'CONFIRMED', -100, NOW())
      `,
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`
        INSERT INTO "DocumentExtraction" (id, "createdById", "sourceText", "lineItems", "totalAmount", flags, "modelName", "isMock")
        VALUES (gen_random_uuid(), ${user.id}::uuid, 'negative total test', '[]'::jsonb, -5.00, ARRAY[]::text[], 'mock', true)
      `,
    ).rejects.toThrow();
  });
});
