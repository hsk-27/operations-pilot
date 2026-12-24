import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { Role } from '@prisma/client';
import { prisma } from '../src/lib/prisma.js';
import { sha256Hex } from '../src/lib/crypto.js';
import {
  CSRF_COOKIE_NAME,
  generateCsrfToken,
  parseDurationToMs,
  REFRESH_COOKIE_NAME,
} from '../src/lib/cookies.js';
import { env } from '../src/config/env.js';
import { signAccessToken, signRefreshToken } from '../src/lib/jwt.js';

export async function resetDatabase(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "Session",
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

export function extractSetCookies(setCookieHeader: string | string[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!setCookieHeader) {
    return map;
  }
  const entries = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const entry of entries) {
    const pair = entry.split(';', 1)[0];
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const name = pair.slice(0, eqIdx).trim();
    const rawVal = pair.slice(eqIdx + 1).trim();
    try {
      map.set(name, decodeURIComponent(rawVal));
    } catch {
      map.set(name, rawVal);
    }
  }
  return map;
}

export function buildCookieHeader(refreshToken: string, csrfToken: string): string {
  return `${REFRESH_COOKIE_NAME}=${encodeURIComponent(refreshToken)}; ${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}`;
}

export function buildMinimalPdfBuffer(text: string): Buffer {
  const safeText = text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const stream = `BT\n/F1 12 Tf\n72 720 Td\n(${safeText}) Tj\nET`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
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

  const sessionId = crypto.randomUUID();
  const refreshToken = signRefreshToken({
    userId: user.id,
    sessionId,
    tokenVersion: user.tokenVersion,
  });
  const csrfToken = generateCsrfToken();

  const session = await prisma.session.create({
    data: {
      id: sessionId,
      userId: user.id,
      refreshTokenHash: sha256Hex(refreshToken),
      expiresAt: new Date(Date.now() + parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN)),
    },
  });

  const accessToken = signAccessToken({
    userId: user.id,
    sessionId,
    email: user.email,
    role: user.role,
    tokenVersion: user.tokenVersion,
  });

  return {
    user,
    session,
    accessToken,
    refreshToken,
    csrfToken,
    cookieHeader: buildCookieHeader(refreshToken, csrfToken),
  };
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
