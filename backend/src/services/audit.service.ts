import { prisma } from '../lib/prisma.js';
import {
  auditRepository,
  computeAuditEventHash,
  GENESIS_AUDIT_HASH,
} from '../repositories/audit.repository.js';
import type { ListAuditLogsQuery } from '../validators/audit.validator.js';

export interface AuditChainVerificationResult {
  valid: boolean;
  totalEvents: number;
  headHash: string;
  brokenAtSequence?: string;
  reason?: string;
}

function serializeAuditLog<T extends { sequenceNumber: bigint }>(entry: T) {
  return {
    ...entry,
    sequenceNumber: entry.sequenceNumber.toString(),
  };
}

export const auditService = {
  async list(query: ListAuditLogsQuery) {
    const { items, total } = await auditRepository.findManyPaginated(query);
    return {
      items: items.map(serializeAuditLog),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  },

  /**
   * Walks the entire AuditLog ordered by sequenceNumber ASC and verifies:
   * - Contiguous sequence numbers (1, 2, 3, ...) — detects deleted or reordered rows.
   * - prevHash linkage matching the prior entry's eventHash.
   * - Recomputed canonical SHA-256 eventHash matching the stored digest.
   */
  async verifyChain(batchSize = 500): Promise<AuditChainVerificationResult> {
    let expectedSequence = 1n;
    let expectedPrevHash = GENESIS_AUDIT_HASH;
    let totalEvents = 0;
    let cursorSeq: bigint | undefined;

    while (true) {
      const batch = await prisma.auditLog.findMany({
        where: cursorSeq !== undefined ? { sequenceNumber: { gt: cursorSeq } } : undefined,
        orderBy: { sequenceNumber: 'asc' },
        take: batchSize,
      });

      if (batch.length === 0) {
        break;
      }

      for (const row of batch) {
        totalEvents += 1;
        if (row.sequenceNumber !== expectedSequence) {
          return {
            valid: false,
            totalEvents,
            headHash: expectedPrevHash,
            brokenAtSequence: row.sequenceNumber.toString(),
            reason: `Sequence gap or reorder: expected ${expectedSequence.toString()}, got ${row.sequenceNumber.toString()}`,
          };
        }

        if (row.prevHash !== expectedPrevHash) {
          return {
            valid: false,
            totalEvents,
            headHash: expectedPrevHash,
            brokenAtSequence: row.sequenceNumber.toString(),
            reason: `Broken prevHash link at sequence ${row.sequenceNumber.toString()}`,
          };
        }

        const recomputed = computeAuditEventHash({
          sequenceNumber: row.sequenceNumber,
          id: row.id,
          createdAt: row.createdAt,
          actorId: row.actorId,
          actorEmail: row.actorEmail,
          action: row.action,
          entityType: row.entityType,
          entityId: row.entityId,
          metadata: row.metadata,
          prevHash: row.prevHash,
        });

        if (recomputed !== row.eventHash) {
          return {
            valid: false,
            totalEvents,
            headHash: expectedPrevHash,
            brokenAtSequence: row.sequenceNumber.toString(),
            reason: `Event hash mismatch at sequence ${row.sequenceNumber.toString()} (content modified)`,
          };
        }

        expectedPrevHash = row.eventHash;
        expectedSequence += 1n;
        cursorSeq = row.sequenceNumber;
      }
    }

    return {
      valid: true,
      totalEvents,
      headHash: expectedPrevHash,
    };
  },
};
