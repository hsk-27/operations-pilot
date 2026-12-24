import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';

const VALID_PROD_BASE: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  PORT: '4000',
  DATABASE_URL: 'postgresql://ops_runtime:Xk9#mQp2Lr7!vT4wZn8@postgres:5432/operations_pilot',
  JWT_ACCESS_SECRET: 'a8K2mP9qR4sT7uV1wX5yZ0bC3dE6fG8hJ2kL4nP6qR8s',
  JWT_REFRESH_SECRET: 'z1Y9xW7vU5tS3rQ2pN8mL6kJ4hG2fE0dC9bA7yX5wV3u',
  CORS_ORIGIN: 'https://ops.example.com',
  GEMINI_MOCK_MODE: 'true',
};

describe('Environment Configuration Fail-Closed Validation', () => {
  it('accepts a strong production environment and sets secure defaults', () => {
    const parsed = parseEnv(VALID_PROD_BASE);
    expect(parsed.COOKIE_SECURE).toBe(true);
    expect(parsed.TRUST_PROXY_HOPS).toBe(1);
    expect(parsed.ALLOWED_ORIGINS).toEqual(['https://ops.example.com']);
  });

  it('rejects missing mandatory production secrets', () => {
    expect(() => parseEnv({ NODE_ENV: 'production' })).toThrow(/Invalid environment configuration/);
  });

  it('rejects identical access and refresh secrets', () => {
    expect(() =>
      parseEnv({
        ...VALID_PROD_BASE,
        JWT_REFRESH_SECRET: VALID_PROD_BASE.JWT_ACCESS_SECRET,
      }),
    ).toThrow(/must differ from JWT_ACCESS_SECRET/);
  });

  it('rejects known development placeholder secrets in production', () => {
    expect(() =>
      parseEnv({
        ...VALID_PROD_BASE,
        JWT_ACCESS_SECRET: 'replace-with-random-secret-key-at-least-32-chars',
      }),
    ).toThrow(/known development placeholder/);

    expect(() =>
      parseEnv({
        ...VALID_PROD_BASE,
        DATABASE_URL: 'postgresql://opspilot:opspilot_dev_password@postgres:5432/operations_pilot',
      }),
    ).toThrow(/known development placeholder password/);
  });

  it('rejects low-entropy JWT secrets in production', () => {
    expect(() =>
      parseEnv({
        ...VALID_PROD_BASE,
        JWT_ACCESS_SECRET: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
    ).toThrow(/insufficient character variety/);
  });

  it('rejects wildcard and malformed CORS origins in production', () => {
    expect(() =>
      parseEnv({
        ...VALID_PROD_BASE,
        CORS_ORIGIN: '*',
      }),
    ).toThrow(/Wildcard CORS_ORIGIN/);

    expect(() =>
      parseEnv({
        ...VALID_PROD_BASE,
        CORS_ORIGIN: 'https://ops.example.com/subpath',
      }),
    ).toThrow(/Invalid CORS origin/);
  });

  it('requires real non-placeholder GEMINI_API_KEY when GEMINI_MOCK_MODE=false', () => {
    expect(() =>
      parseEnv({
        ...VALID_PROD_BASE,
        GEMINI_MOCK_MODE: 'false',
        GEMINI_API_KEY: '',
      }),
    ).toThrow(/GEMINI_API_KEY is required/);

    expect(() =>
      parseEnv({
        ...VALID_PROD_BASE,
        GEMINI_MOCK_MODE: 'false',
        GEMINI_API_KEY: 'change-me-real-key',
      }),
    ).toThrow(/placeholder value in production/);
  });

  it('rejects malformed JWT duration strings', () => {
    expect(() =>
      parseEnv({
        ...VALID_PROD_BASE,
        JWT_ACCESS_EXPIRES_IN: '15minutes',
      }),
    ).toThrow(/valid duration/);
  });
});
