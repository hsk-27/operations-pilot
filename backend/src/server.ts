import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
import { app } from './app.js';

const server = app.listen(env.PORT, () => {
  console.log(
    `[operations-pilot] API listening on http://localhost:${env.PORT} (env=${env.NODE_ENV}, geminiMock=${env.GEMINI_MOCK_MODE})`,
  );
  console.log(`[operations-pilot] Swagger UI available at http://localhost:${env.PORT}/api/docs`);
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`[operations-pilot] Received ${signal}, shutting down gracefully...`);

  const forceTimer = setTimeout(() => {
    console.error('[operations-pilot] Forced shutdown after timeout');
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  server.close(async (closeErr) => {
    try {
      await prisma.$disconnect();
    } catch (disconnectErr) {
      console.error('[operations-pilot] Error disconnecting Prisma:', disconnectErr);
    }
    clearTimeout(forceTimer);
    process.exit(closeErr ? 1 : 0);
  });
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
