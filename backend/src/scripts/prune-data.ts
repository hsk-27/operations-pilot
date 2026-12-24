import 'dotenv/config';
import { prisma } from '../lib/prisma.js';
import { auditRepository } from '../repositories/audit.repository.js';

const SESSION_RETENTION_DAYS = Number(process.env.SESSION_RETENTION_DAYS ?? 30);

/**
 * Deletes expired idempotency keys and expired/revoked sessions older than the
 * configured retention window. Intentionally NEVER deletes AuditLog rows.
 */
async function main(): Promise<void> {
  const now = new Date();
  const sessionCutoff = new Date(now.getTime() - SESSION_RETENTION_DAYS * 24 * 60 * 60 * 1000);

  const [deletedKeys, deletedSessions] = await prisma.$transaction(async (tx) => {
    const keys = await tx.idempotencyKey.deleteMany({
      where: { expiresAt: { lt: now } },
    });
    const sessions = await tx.session.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: sessionCutoff } },
          { revokedAt: { lt: sessionCutoff } },
        ],
      },
    });

    await auditRepository.create(
      {
        actorId: null,
        actorEmail: 'system@opspilot.local',
        action: 'DATA_PRUNED',
        entityType: 'System',
        entityId: 'retention-job',
        metadata: {
          deletedIdempotencyKeys: keys.count,
          deletedSessions: sessions.count,
          sessionRetentionDays: SESSION_RETENTION_DAYS,
        },
      },
      tx,
    );

    return [keys.count, sessions.count] as const;
  });

  console.log(
    JSON.stringify({ deletedIdempotencyKeys: deletedKeys, deletedSessions }, null, 2),
  );
}

main()
  .catch((err) => {
    console.error('[data:prune] Error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
