import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
import { logger } from './lib/logger.js';
import { app } from './app.js';

const server = app.listen(env.PORT, () => {
  logger.info('Operations Pilot API listening', {
    port: env.PORT,
    nodeEnv: env.NODE_ENV,
    geminiMockMode: env.GEMINI_MOCK_MODE,
    cookieSecure: env.COOKIE_SECURE,
    trustProxyHops: env.TRUST_PROXY_HOPS,
  });
});

// Guard against Slowloris-style hung HTTP headers/bodies while keeping SSE alive.
server.headersTimeout = 15_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 65_000;

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info('Graceful shutdown initiated', { signal });

  const forceTimer = setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  server.close(async (closeErr) => {
    try {
      await prisma.$disconnect();
    } catch (disconnectErr) {
      logger.error('Error disconnecting Prisma during shutdown', { error: disconnectErr });
    }
    clearTimeout(forceTimer);
    process.exit(closeErr ? 1 : 0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
