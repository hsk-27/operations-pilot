import { Router } from 'express';
import { Role } from '@prisma/client';
import { productController } from '../controllers/product.controller.js';
import { authenticate, requireRoles } from '../middleware/auth.middleware.js';
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middleware/validate.middleware.js';
import { uuidParamSchema } from '../validators/auth.validator.js';
import {
  adjustStockSchema,
  createProductSchema,
  listProductsQuerySchema,
} from '../validators/product.validator.js';

export const productRouter = Router();

productRouter.use(authenticate);

productRouter.get('/', validateQuery(listProductsQuerySchema), productController.list);
productRouter.get('/:id', validateParams(uuidParamSchema), productController.getById);
productRouter.post(
  '/',
  requireRoles(Role.ADMIN, Role.OPERATOR),
  validateBody(createProductSchema),
  productController.create,
);
productRouter.patch(
  '/:id/stock',
  requireRoles(Role.ADMIN, Role.OPERATOR),
  validateParams(uuidParamSchema),
  validateBody(adjustStockSchema),
  productController.adjustStock,
);
