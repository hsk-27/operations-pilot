import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Role } from '@prisma/client';
import { app } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { auditRepository } from '../src/repositories/audit.repository.js';
import { auditService } from '../src/services/audit.service.js';
import { createUserWithToken, resetDatabase } from './helpers.js';

describe('Audit Log Integrity: Hash Chain, Concurrency, Redaction & Append-Only Trigger', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('maintains contiguous sequence numbers and valid SHA-256 chain under concurrent appends', async () => {
    const { user } = await createUserWithToken({
      email: 'chain-writer@test.local',
      role: Role.ADMIN,
    });

    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        auditRepository.create({
          actorId: user.id,
          actorEmail: user.email,
          action: 'CONCURRENT_TEST_EVENT',
          entityType: 'Test',
          entityId: `entity-${idx}`,
          metadata: {
            index: idx,
            password: 'should-never-be-stored',
            nested: { apiKey: 'AIza-secret-should-redact', safe: 'ok' },
          },
        }),
      ),
    );

    const rows = await prisma.auditLog.findMany({ orderBy: { sequenceNumber: 'asc' } });
    expect(rows).toHaveLength(10);
    expect(rows.map((r) => r.sequenceNumber.toString())).toEqual([
      '1', '2', '3', '4', '5', '6', '7', '8', '9', '10',
    ]);

    for (const row of rows) {
      const meta = row.metadata as {
        password: string;
        nested: { apiKey: string; safe: string };
      };
      expect(meta.password).toBe('[REDACTED]');
      expect(meta.nested.apiKey).toBe('[REDACTED]');
      expect(meta.nested.safe).toBe('ok');
    }

    const result = await auditService.verifyChain();
    expect(result.valid).toBe(true);
    expect(result.totalEvents).toBe(10);
  });

  it('blocks normal UPDATE and DELETE statements via PostgreSQL trigger (ERRCODE 55000)', async () => {
    const { user } = await createUserWithToken({
      email: 'trigger@test.local',
      role: Role.ADMIN,
    });

    const entry = await auditRepository.create({
      actorId: user.id,
      actorEmail: user.email,
      action: 'TRIGGER_TEST',
      entityType: 'Test',
      entityId: 't-1',
      metadata: { intact: true },
    });

    await expect(
      prisma.$executeRaw`UPDATE "AuditLog" SET action = 'FORGED' WHERE id = ${entry.id}::uuid`,
    ).rejects.toThrow(/append-only/i);

    await expect(
      prisma.$executeRaw`DELETE FROM "AuditLog" WHERE id = ${entry.id}::uuid`,
    ).rejects.toThrow(/append-only/i);
  });

  it('detects content tampering and deleted sequence gaps via verifyChain and HTTP endpoint', async () => {
    const { user, accessToken } = await createUserWithToken({
      email: 'tamper-admin@test.local',
      role: Role.ADMIN,
    });

    const entries = [];
    for (let i = 0; i < 3; i++) {
      entries.push(
        await auditRepository.create({
          actorId: user.id,
          actorEmail: user.email,
          action: 'CHAIN_ITEM',
          entityType: 'Order',
          entityId: `ord-${i}`,
          metadata: { step: i },
        }),
      );
    }

    // Temporarily disable trigger ONLY in disposable test DB to simulate a compromised DB owner.
    const targetId = entries[1]?.id ?? '';
    await prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" DISABLE TRIGGER "audit_log_no_update_delete"`);
    try {
      await prisma.$executeRaw`
        UPDATE "AuditLog"
        SET metadata = '{"step":999}'::jsonb
        WHERE id = ${targetId}::uuid
      `;

      const httpCheck = await request(app)
        .get('/api/audit-logs/verify')
        .set('Authorization', `Bearer ${accessToken}`);
      expect(httpCheck.status).toBe(409);
      expect(httpCheck.body.valid).toBe(false);
      expect(httpCheck.body.brokenAtSequence).toBe('2');
      expect(httpCheck.body.reason).toContain('Event hash mismatch');

      // Deleting row #2 leaves a sequence gap (1 -> 3).
      await prisma.$executeRaw`DELETE FROM "AuditLog" WHERE id = ${targetId}::uuid`;
      const gapCheck = await auditService.verifyChain();
      expect(gapCheck.valid).toBe(false);
      expect(gapCheck.brokenAtSequence).toBe('3');
      expect(gapCheck.reason).toContain('Sequence gap');
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE "AuditLog" ENABLE TRIGGER "audit_log_no_update_delete"`);
    }
  });
});
