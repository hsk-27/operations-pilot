import { Router } from 'express';
import { aiController } from '../controllers/ai.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/rateLimit.middleware.js';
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

const extractRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: 'ai-extract',
});

const assistantRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  keyPrefix: 'ai-assistant',
});

aiRouter.use(authenticate);

aiRouter.post(
  '/extract-document',
  extractRateLimiter,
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
  assistantRateLimiter,
  validateBody(opsAssistantRequestSchema),
  aiController.opsAssistant,
);
