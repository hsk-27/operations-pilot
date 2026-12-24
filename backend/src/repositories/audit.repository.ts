import crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { canonicalJson, sha256Hex } from '../lib/crypto.js';
import { redactValue } from '../lib/logger.js';
import type { DbClient } from './product.repository.js';

export const GENESIS_AUDIT_HASH = '0'.repeat(64);
// Transaction-scoped advisory lock key serializing AuditLog sequence & hash-chain appends.
const AUDIT_CHAIN_LOCK_KEY = 91827364501n;

export interface AuditHashInput {
  sequenceNumber: bigint;
  id: string;
  createdAt: Date;
  actorId: string | null;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: unknown;
  prevHash: string;
}

export function computeAuditEventHash(entry: AuditHashInput): string {
  return sha256Hex(
    canonicalJson({
      sequenceNumber: entry.sequenceNumber.toString(),
      id: entry.id,
      createdAt: entry.createdAt.toISOString(),
      actorId: entry.actorId,
      actorEmail: entry.actorEmail,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId,
      metadata: entry.metadata,
      prevHash: entry.prevHash,
    }),
  );
}

async function appendWithChainLock(
  tx: Prisma.TransactionClient,
  data: {
    actorId: string | null;
    actorEmail: string;
    action: string;
    entityType: string;
    entityId: string;
    metadata: Prisma.InputJsonValue;
  },
) {
  // Serialize chain tip reads across concurrent transactions so sequenceNumber
  // stays contiguous and prevHash always points to the committed predecessor.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_LOCK_KEY}::bigint)`;

  const lastRows = await tx.$queryRaw<Array<{ sequenceNumber: bigint; eventHash: string }>>`
    SELECT "sequenceNumber", "eventHash"
    FROM "AuditLog"
    ORDER BY "sequenceNumber" DESC
    LIMIT 1
  `;
  const last = lastRows[0];
  const sequenceNumber = last ? last.sequenceNumber + 1n : 1n;
  const prevHash = last ? last.eventHash : GENESIS_AUDIT_HASH;

  const id = crypto.randomUUID();
  const createdAt = new Date();
  const sanitizedMetadata = redactValue(data.metadata) as Prisma.InputJsonValue;

  const eventHash = computeAuditEventHash({
    sequenceNumber,
    id,
    createdAt,
    actorId: data.actorId,
    actorEmail: data.actorEmail,
    action: data.action,
    entityType: data.entityType,
    entityId: data.entityId,
    metadata: sanitizedMetadata,
    prevHash,
  });

  return tx.auditLog.create({
    data: {
      id,
      sequenceNumber,
      actorId: data.actorId,
      actorEmail: data.actorEmail,
      action: data.action,
      entityType: data.entityType,
      entityId: data.entityId,
      metadata: sanitizedMetadata,
      prevHash,
      eventHash,
      createdAt,
    },
  });
}

export const auditRepository = {
  create(
    data: {
      actorId: string | null;
      actorEmail: string;
      action: string;
      entityType: string;
      entityId: string;
      metadata: Prisma.InputJsonValue;
    },
    db: DbClient = prisma,
  ) {
    if ('$transaction' in db) {
      return db.$transaction((tx) => appendWithChainLock(tx, data));
    }
    return appendWithChainLock(db, data);
  },

  async findManyPaginated(params: {
    page: number;
    pageSize: number;
    action?: string;
    entityType?: string;
    actorEmail?: string;
  }) {
    const { page, pageSize, action, entityType, actorEmail } = params;
    const where: Prisma.AuditLogWhereInput = {
      ...(action ? { action: { equals: action, mode: 'insensitive' } } : {}),
      ...(entityType ? { entityType: { equals: entityType, mode: 'insensitive' } } : {}),
      ...(actorEmail ? { actorEmail: { contains: actorEmail, mode: 'insensitive' } } : {}),
    };

    const [items, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: [{ sequenceNumber: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.auditLog.count({ where }),
    ]);

    return { items, total };
  },

  findRecent(params: { limit: number; action?: string; entityType?: string }) {
    const where: Prisma.AuditLogWhereInput = {
      ...(params.action ? { action: { equals: params.action, mode: 'insensitive' } } : {}),
      ...(params.entityType
        ? { entityType: { equals: params.entityType, mode: 'insensitive' } }
        : {}),
    };
    return prisma.auditLog.findMany({
      where,
      orderBy: [{ sequenceNumber: 'desc' }],
      take: params.limit,
    });
  },
};
