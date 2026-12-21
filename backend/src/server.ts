import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
import { app } from './app.js';

const server = app.listen(env.PORT, () => {
  console.log(
    `[operations-pilot] API listening on http://localhost:${env.PORT} (env=${env.NODE_ENV}, geminiMock=${env.GEMINI_MOCK_MODE})`,
  );
  console.log(`[operations-pilot] Swagger UI available at http://localhost:${env.PORT}/api/docs`);
});

async function shutdown(signal: string): Promise<void> {
  console.log(`[operations-pilot] Received ${signal}, shutting down gracefully...`);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => {
    console.error('[operations-pilot] Forced shutdown after timeout');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
