import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';
import { prisma } from '../src/lib/prisma.js';
import { signAccessToken } from '../src/lib/jwt.js';

export async function resetDatabase(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "IdempotencyKey",
      "OrderItem",
      "Order",
      "AuditLog",
      "DocumentExtraction",
      "Product",
      "User"
    RESTART IDENTITY CASCADE
  `);
}

export async function createUserWithToken(options: {
  email: string;
  name?: string;
  password?: string;
  role: Role;
}) {
  const passwordHash = await bcrypt.hash(options.password ?? 'TestPass123!', 4);
  const user = await prisma.user.create({
    data: {
      email: options.email,
      name: options.name ?? 'Test User',
      passwordHash,
      role: options.role,
    },
  });

  const accessToken = signAccessToken({
    userId: user.id,
    email: user.email,
    role: user.role,
    tokenVersion: user.tokenVersion,
  });

  return { user, accessToken };
}

export async function createProduct(overrides?: {
  sku?: string;
  name?: string;
  unitPriceCents?: number;
  stock?: number;
  lowStockThreshold?: number;
}) {
  return prisma.product.create({
    data: {
      sku: overrides?.sku ?? 'SKU-TEST-01',
      name: overrides?.name ?? 'Industrial Valve',
      description: 'Test component',
      unitPriceCents: overrides?.unitPriceCents ?? 2500,
      stock: overrides?.stock ?? 10,
      lowStockThreshold: overrides?.lowStockThreshold ?? 5,
    },
  });
}
