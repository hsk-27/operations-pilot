import type { Request, Response } from 'express';
import { authService } from '../services/auth.service.js';
import { getAuthenticatedUser } from '../middleware/auth.middleware.js';
import type { LoginInput, RefreshInput, RegisterInput } from '../validators/auth.validator.js';

export const authController = {
  async register(req: Request, res: Response): Promise<void> {
    const input = req.validatedBody as RegisterInput;
    const result = await authService.register(input);
    res.status(201).json(result);
  },

  async login(req: Request, res: Response): Promise<void> {
    const input = req.validatedBody as LoginInput;
    const result = await authService.login(input);
    res.status(200).json(result);
  },

  async refresh(req: Request, res: Response): Promise<void> {
    const input = req.validatedBody as RefreshInput;
    const result = await authService.refresh(input.refreshToken);
    res.status(200).json(result);
  },

  async logout(req: Request, res: Response): Promise<void> {
    const user = getAuthenticatedUser(req);
    await authService.logout(user.id);
    res.status(204).send();
  },

  async me(req: Request, res: Response): Promise<void> {
    const user = getAuthenticatedUser(req);
    const profile = await authService.getProfile(user.id);
    res.status(200).json({ user: profile });
  },
};
