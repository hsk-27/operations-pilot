import 'dotenv/config';
import { prisma } from '../lib/prisma.js';
import { auditService } from '../services/audit.service.js';

async function main(): Promise<void> {
  const result = await auditService.verifyChain();
  console.log(JSON.stringify(result, null, 2));
  if (!result.valid) {
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error('[audit:verify] Error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
