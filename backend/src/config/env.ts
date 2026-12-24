import 'dotenv/config';
import { z } from 'zod';

const DURATION_REGEX = /^\d+(ms|s|m|h|d|w|y)$/;

const KNOWN_PLACEHOLDER_PATTERNS = [
  'dev-access-secret',
  'dev-refresh-secret',
  'replace-with-',
  'change-me',
  'changeme',
  'example-secret',
  'test-access-secret',
  'test-refresh-secret',
  'ci-access-secret',
  'ci-refresh-secret',
  'opspilot_dev_password',
  'opspilot_ci_password',
  'postgres_password',
  'secret-key',
];

function containsPlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  return KNOWN_PLACEHOLDER_PATTERNS.some((pattern) => lower.includes(pattern));
}

function hasSufficientEntropy(value: string): boolean {
  return new Set(value).size >= 12;
}

function isValidHttpOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.origin === origin
    );
  } catch {
    return false;
  }
}

const optionalBoolString = z
  .enum(['true', 'false'])
  .optional()
  .transform((val) => (val === undefined ? undefined : val === 'true'));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    JWT_ACCESS_SECRET: z
      .string()
      .min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    JWT_REFRESH_SECRET: z
      .string()
      .min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
    JWT_ACCESS_EXPIRES_IN: z
      .string()
      .regex(DURATION_REGEX, 'Must be a valid duration such as 15m or 1h')
      .default('15m'),
    JWT_REFRESH_EXPIRES_IN: z
      .string()
      .regex(DURATION_REGEX, 'Must be a valid duration such as 7d or 24h')
      .default('7d'),
    JWT_ISSUER: z.string().trim().min(2).max(120).default('operations-pilot'),
    JWT_AUDIENCE: z.string().trim().min(2).max(120).default('operations-pilot-api'),
    COOKIE_SECURE: optionalBoolString,
    COOKIE_SAME_SITE: z.enum(['lax', 'strict']).default('lax'),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).optional(),
    CORS_ORIGIN: z.string().default('http://localhost:5173'),
    GEMINI_MOCK_MODE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((val) => val === 'true'),
    GEMINI_API_KEY: z.string().optional().default(''),
    GEMINI_MODEL: z.string().min(1).default('gemini-2.5-flash'),
    GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
    GEMINI_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  })
  .superRefine((data, ctx) => {
    if (data.JWT_ACCESS_SECRET === data.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET',
      });
    }

    if (!data.GEMINI_MOCK_MODE && data.GEMINI_API_KEY.trim().length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['GEMINI_API_KEY'],
        message: 'GEMINI_API_KEY is required when GEMINI_MOCK_MODE=false',
      });
    }

    const origins = data.CORS_ORIGIN.split(',')
      .map((o) => o.trim())
      .filter(Boolean);

    if (origins.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGIN'],
        message: 'CORS_ORIGIN must specify at least one origin',
      });
    }

    if (data.NODE_ENV === 'production') {
      if (containsPlaceholder(data.JWT_ACCESS_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_ACCESS_SECRET'],
          message: 'JWT_ACCESS_SECRET cannot use a known development placeholder in production',
        });
      }
      if (!hasSufficientEntropy(data.JWT_ACCESS_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_ACCESS_SECRET'],
          message: 'JWT_ACCESS_SECRET has insufficient character variety for production',
        });
      }
      if (containsPlaceholder(data.JWT_REFRESH_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_REFRESH_SECRET'],
          message: 'JWT_REFRESH_SECRET cannot use a known development placeholder in production',
        });
      }
      if (!hasSufficientEntropy(data.JWT_REFRESH_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_REFRESH_SECRET'],
          message: 'JWT_REFRESH_SECRET has insufficient character variety for production',
        });
      }
      if (containsPlaceholder(data.DATABASE_URL)) {
        ctx.addIssue({
          code: 'custom',
          path: ['DATABASE_URL'],
          message: 'DATABASE_URL cannot use a known development placeholder password in production',
        });
      }
      for (const origin of origins) {
        if (origin === '*') {
          ctx.addIssue({
            code: 'custom',
            path: ['CORS_ORIGIN'],
            message: 'Wildcard CORS_ORIGIN (*) is prohibited in production',
          });
        } else if (!isValidHttpOrigin(origin)) {
          ctx.addIssue({
            code: 'custom',
            path: ['CORS_ORIGIN'],
            message: `Invalid CORS origin "${origin}" (expected exact scheme://host[:port])`,
          });
        }
      }
      if (!data.GEMINI_MOCK_MODE && containsPlaceholder(data.GEMINI_API_KEY)) {
        ctx.addIssue({
          code: 'custom',
          path: ['GEMINI_API_KEY'],
          message: 'GEMINI_API_KEY cannot use a placeholder value in production',
        });
      }
    }
  })
  .transform((data) => ({
    ...data,
    COOKIE_SECURE: data.COOKIE_SECURE ?? data.NODE_ENV === 'production',
    TRUST_PROXY_HOPS: data.TRUST_PROXY_HOPS ?? (data.NODE_ENV === 'production' ? 1 : 0),
    ALLOWED_ORIGINS: data.CORS_ORIGIN.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  }));

export function parseEnv(source: NodeJS.ProcessEnv) {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }
  return parsed.data;
}

export const env = parseEnv(process.env);
export type Env = typeof env;
