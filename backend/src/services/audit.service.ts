import { auditRepository } from '../repositories/audit.repository.js';
import type { ListAuditLogsQuery } from '../validators/audit.validator.js';

export const auditService = {
  async list(query: ListAuditLogsQuery) {
    const { items, total } = await auditRepository.findManyPaginated(query);
    return {
      items,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  },
};
