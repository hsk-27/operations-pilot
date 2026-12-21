import type { Request, Response } from 'express';
import { auditService } from '../services/audit.service.js';
import type { ListAuditLogsQuery } from '../validators/audit.validator.js';

export const auditController = {
  async list(req: Request, res: Response): Promise<void> {
    const query = req.validatedQuery as ListAuditLogsQuery;
    const result = await auditService.list(query);
    res.status(200).json(result);
  },
};
