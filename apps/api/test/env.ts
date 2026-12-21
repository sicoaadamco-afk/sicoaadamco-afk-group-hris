// Test configuration. The test database is dropped and recreated on every run.
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = process.env.TEST_DB_NAME ?? 'hris_test';
const admin = process.env.TEST_PG_ADMIN_URL ?? 'postgresql://hris:hris@localhost:5432/postgres';
process.env.TEST_PG_ADMIN_URL = admin;
process.env.DATABASE_URL = admin.replace(/\/[^/]*$/, `/${process.env.TEST_DB_NAME}`);
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-0123';
process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.STORAGE_DIR = './storage-test';
process.env.SEED_MUST_CHANGE = 'false';
process.env.SEED_PASSWORD = 'Sample#Pass2026';
process.env.RATE_LIMIT_PER_MINUTE = '100000';
process.env.LOGIN_RATE_LIMIT_PER_MINUTE = '1000';
