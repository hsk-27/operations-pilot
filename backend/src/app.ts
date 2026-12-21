import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
import { openApiSpec } from './docs/openapi.js';
import { authRouter } from './routes/auth.routes.js';
import { productRouter } from './routes/product.routes.js';
import { orderRouter } from './routes/order.routes.js';
import { aiRouter } from './routes/ai.routes.js';
import { auditRouter } from './routes/audit.routes.js';
import { requestIdMiddleware } from './middleware/requestId.middleware.js';
import { createRateLimiter } from './middleware/rateLimit.middleware.js';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';

async function checkDatabaseWithTimeout(timeoutMs = 2000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Database healthcheck timeout')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.NODE_ENV === 'production') {
    // Trust the immediate reverse proxy (e.g. Nginx) so req.ip reflects the real client IP.
    app.set('trust proxy', 1);
  }

  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.use(requestIdMiddleware);

  app.use(
    helmet({
      // Swagger UI uses inline scripts/styles on /api/docs.
      contentSecurityPolicy: false,
    }),
  );

  app.use(
    cors({
      origin: (origin, callback) => {
        const allowWildcard = env.NODE_ENV !== 'production' && allowedOrigins.includes('*');
        if (!origin || allowWildcard || allowedOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
      exposedHeaders: ['Idempotency-Replayed', 'X-Request-Id'],
    }),
  );

  app.use(express.json({ limit: '1mb' }));

  const authRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    keyPrefix: 'auth',
  });
  const aiRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 20,
    keyPrefix: 'ai',
  });

  app.get('/health', async (_req, res) => {
    try {
      await checkDatabaseWithTimeout(2000);
      res.status(200).json({
        status: 'ok',
        database: 'up',
        mockAiMode: env.GEMINI_MOCK_MODE,
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'degraded',
        database: 'down',
        mockAiMode: env.GEMINI_MOCK_MODE,
        timestamp: new Date().toISOString(),
      });
    }
  });

  app.get('/api/docs.json', (_req, res) => {
    res.status(200).json(openApiSpec);
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.use('/api/auth', authRateLimiter, authRouter);
  app.use('/api/products', productRouter);
  app.use('/api/orders', orderRouter);
  app.use('/api/ai', aiRateLimiter, aiRouter);
  app.use('/api/audit-logs', auditRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

export const app = createApp();
