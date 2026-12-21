import { Router } from 'express';
import { Role } from '@prisma/client';
import { orderController } from '../controllers/order.controller.js';
import { authenticate, requireRoles } from '../middleware/auth.middleware.js';
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middleware/validate.middleware.js';
import { uuidParamSchema } from '../validators/auth.validator.js';
import {
  createOrderSchema,
  listOrdersQuerySchema,
  updateOrderStatusSchema,
} from '../validators/order.validator.js';

export const orderRouter = Router();

orderRouter.use(authenticate);

orderRouter.get('/', validateQuery(listOrdersQuerySchema), orderController.list);
orderRouter.get('/:id', validateParams(uuidParamSchema), orderController.getById);
orderRouter.post('/', validateBody(createOrderSchema), orderController.create);
orderRouter.patch(
  '/:id/status',
  requireRoles(Role.ADMIN, Role.OPERATOR),
  validateParams(uuidParamSchema),
  validateBody(updateOrderStatusSchema),
  orderController.updateStatus,
);
