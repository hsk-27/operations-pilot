// Set required test env defaults before importing env/app modules.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgresql://opspilot:opspilot_dev_password@localhost:5432/operations_pilot_test?schema=public';
process.env.JWT_ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET ?? 'test-access-secret-key-must-be-at-least-32-chars';
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET ?? 'test-refresh-secret-key-must-be-at-least-32-chars';
process.env.GEMINI_MOCK_MODE = 'true';
process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY ?? 'test-dummy-key';
