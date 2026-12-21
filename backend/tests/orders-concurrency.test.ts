import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Role } from '@prisma/client';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { createProduct, createUserWithToken, resetDatabase } from './helpers.js';

describe('Orders: Idempotency and Concurrency Safety', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('replays identical order for duplicate Idempotency-Key and rejects payload mismatch', async () => {
    const { accessToken } = await createUserWithToken({
      email: 'ops@test.local',
      role: Role.OPERATOR,
    });
    const product = await createProduct({ sku: 'IDEMP-01', stock: 10, unitPriceCents: 1500 });
    const idempotencyKey = 'checkout-key-0001';

    const first = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ items: [{ productId: product.id, quantity: 3 }], notes: 'Retryable request' });
    expect(first.status).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();

    const replay = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ items: [{ productId: product.id, quantity: 3 }], notes: 'Retryable request' });
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.order.id).toBe(first.body.order.id);

    const mismatch = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Idempotency-Key', idempotencyKey)
      .send({ items: [{ productId: product.id, quantity: 4 }], notes: 'Changed payload' });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const refreshedProduct = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(refreshedProduct.stock).toBe(7);

    const orderCount = await prisma.order.count();
    expect(orderCount).toBe(1);

    const auditCount = await prisma.auditLog.count({ where: { action: 'ORDER_CREATED' } });
    expect(auditCount).toBe(1);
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
    // Stock is 3; each concurrent checkout requests 2 units.
    // Only one can succeed (leaving stock 1) and the other must fail with 409.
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
    expect(finalProduct.stock).toBeGreaterThanOrEqual(0);
    expect(finalProduct.stock).toBe(1);

    const ordersCount = await prisma.order.count();
    expect(ordersCount).toBe(1);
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

    const afterCreate = await prisma.product.findUniqueOrThrow({ where: { id: product.id } });
    expect(afterCreate.stock).toBe(6);

    // Concurrent cancel requests: Order row lock ensures stock is restored only once.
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

    // Terminal state rejects subsequent FULFILLED transition.
    const fulfillCancelled = await request(app)
      .patch(`/api/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ status: 'FULFILLED' });
    expect(fulfillCancelled.status).toBe(409);
    expect(fulfillCancelled.body.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('enforces PostgreSQL CHECK constraint preventing negative product stock', async () => {
    const product = await createProduct({ sku: 'CHECK-01', stock: 2 });
    await expect(
      prisma.$executeRaw`UPDATE "Product" SET stock = -1 WHERE id = ${product.id}::uuid`,
    ).rejects.toThrow();
  });
});
