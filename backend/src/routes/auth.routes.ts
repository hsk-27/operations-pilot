import { Router } from 'express';
import { authController } from '../controllers/auth.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { requireCsrfProtection } from '../middleware/csrf.middleware.js';
import { createRateLimiter } from '../middleware/rateLimit.middleware.js';
import { validateBody } from '../middleware/validate.middleware.js';
import { loginSchema, registerSchema } from '../validators/auth.validator.js';

export const authRouter = Router();

const loginRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 15,
  keyPrefix: 'auth-login',
});

const registerRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: 'auth-register',
});

const refreshRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 60,
  keyPrefix: 'auth-refresh',
});

authRouter.post('/register', registerRateLimiter, validateBody(registerSchema), authController.register);
authRouter.post('/login', loginRateLimiter, validateBody(loginSchema), authController.login);
authRouter.post('/refresh', refreshRateLimiter, requireCsrfProtection, authController.refresh);
authRouter.post('/logout', requireCsrfProtection, authenticate, authController.logout);
authRouter.post('/logout-all', requireCsrfProtection, authenticate, authController.logoutAll);
authRouter.get('/me', authenticate, authController.me);
