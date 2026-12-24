import { Router } from 'express';
import { Role } from '@prisma/client';
import { auditController } from '../controllers/audit.controller.js';
import { authenticate, requireRoles } from '../middleware/auth.middleware.js';
import { validateQuery } from '../middleware/validate.middleware.js';
import { listAuditLogsQuerySchema } from '../validators/audit.validator.js';

export const auditRouter = Router();

auditRouter.use(authenticate, requireRoles(Role.ADMIN, Role.OPERATOR));
auditRouter.get('/', validateQuery(listAuditLogsQuerySchema), auditController.list);
auditRouter.get('/verify', auditController.verify);
