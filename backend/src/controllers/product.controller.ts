import type { Request, Response } from 'express';
import { productService } from '../services/product.service.js';
import { getAuthenticatedUser } from '../middleware/auth.middleware.js';
import type {
  AdjustStockInput,
  CreateProductInput,
  ListProductsQuery,
} from '../validators/product.validator.js';

export const productController = {
  async list(req: Request, res: Response): Promise<void> {
    const query = req.validatedQuery as ListProductsQuery;
    const result = await productService.list(query);
    res.status(200).json(result);
  },

  async getById(req: Request, res: Response): Promise<void> {
    const { id } = req.validatedParams as { id: string };
    const product = await productService.getById(id);
    res.status(200).json({ product });
  },

  async create(req: Request, res: Response): Promise<void> {
    const input = req.validatedBody as CreateProductInput;
    const actor = getAuthenticatedUser(req);
    const product = await productService.create(input, actor);
    res.status(201).json({ product });
  },

  async adjustStock(req: Request, res: Response): Promise<void> {
    const { id } = req.validatedParams as { id: string };
    const input = req.validatedBody as AdjustStockInput;
    const actor = getAuthenticatedUser(req);
    const product = await productService.adjustStock(id, input, actor);
    res.status(200).json({ product });
  },
};
