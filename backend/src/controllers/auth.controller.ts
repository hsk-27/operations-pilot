import type { Request, Response } from 'express';
import { authService } from '../services/auth.service.js';
import { getAuthenticatedUser } from '../middleware/auth.middleware.js';
import { AppError } from '../lib/errors.js';
import {
  clearAuthCookies,
  getCookie,
  REFRESH_COOKIE_NAME,
  setAuthCookies,
} from '../lib/cookies.js';
import type { LoginInput, RegisterInput } from '../validators/auth.validator.js';

function readSessionMeta(req: Request) {
  return {
    userAgent: req.header('user-agent'),
    ipAddress: req.ip ?? req.socket.remoteAddress,
  };
}

export const authController = {
  async register(req: Request, res: Response): Promise<void> {
    const input = req.validatedBody as RegisterInput;
    const issued = await authService.register(input, readSessionMeta(req));
    setAuthCookies(res, issued.refreshToken, issued.csrfToken);
    res.status(201).json({
      user: issued.user,
      accessToken: issued.accessToken,
      csrfToken: issued.csrfToken,
    });
  },

  async login(req: Request, res: Response): Promise<void> {
    const input = req.validatedBody as LoginInput;
    const issued = await authService.login(input, readSessionMeta(req));
    setAuthCookies(res, issued.refreshToken, issued.csrfToken);
    res.status(200).json({
      user: issued.user,
      accessToken: issued.accessToken,
      csrfToken: issued.csrfToken,
    });
  },

  async refresh(req: Request, res: Response): Promise<void> {
    const refreshToken = getCookie(req, REFRESH_COOKIE_NAME);
    if (!refreshToken) {
      throw new AppError(401, 'UNAUTHORIZED', 'Refresh session cookie is missing');
    }
    const issued = await authService.refresh(refreshToken);
    setAuthCookies(res, issued.refreshToken, issued.csrfToken);
    res.status(200).json({
      user: issued.user,
      accessToken: issued.accessToken,
      csrfToken: issued.csrfToken,
    });
  },

  async logout(req: Request, res: Response): Promise<void> {
    const user = getAuthenticatedUser(req);
    await authService.logout(user.sessionId);
    clearAuthCookies(res);
    res.status(204).send();
  },

  async logoutAll(req: Request, res: Response): Promise<void> {
    const user = getAuthenticatedUser(req);
    await authService.logoutAll(user.id);
    clearAuthCookies(res);
    res.status(204).send();
  },

  async me(req: Request, res: Response): Promise<void> {
    const user = getAuthenticatedUser(req);
    const profile = await authService.getProfile(user.id);
    res.status(200).json({ user: profile });
  },
};
