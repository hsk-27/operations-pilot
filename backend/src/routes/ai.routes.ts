import { Router } from 'express';
import { aiController } from '../controllers/ai.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { documentUpload } from '../middleware/upload.middleware.js';
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middleware/validate.middleware.js';
import { uuidParamSchema } from '../validators/auth.validator.js';
import {
  listExtractionsQuerySchema,
  opsAssistantRequestSchema,
} from '../validators/ai.validator.js';

export const aiRouter = Router();

aiRouter.use(authenticate);

aiRouter.post(
  '/extract-document',
  documentUpload.single('file'),
  aiController.extractDocument,
);
aiRouter.get(
  '/extractions',
  validateQuery(listExtractionsQuerySchema),
  aiController.listExtractions,
);
aiRouter.get(
  '/extractions/:id',
  validateParams(uuidParamSchema),
  aiController.getExtractionById,
);
aiRouter.post(
  '/ops-assistant',
  validateBody(opsAssistantRequestSchema),
  aiController.opsAssistant,
);
