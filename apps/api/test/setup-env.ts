import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Test-only configuration. Secrets are random per run; nothing here is used outside tests.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = readFileSync(join(tmpdir(), 'lumio-test-db-url'), 'utf8');
process.env.JWT_ACCESS_SECRET ??= randomBytes(48).toString('base64');
process.env.JWT_MFA_CHALLENGE_SECRET ??= randomBytes(48).toString('base64');
process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
process.env.PUBLIC_PORTAL_URL = 'http://portal.test';
process.env.STAFF_APP_URL = 'http://staff.test';
process.env.EMAIL_FROM = 'Lumio HMS <no-reply@lumio.test>';
process.env.RESEND_API_KEY = '';
process.env.ENFORCE_PRIVILEGED_MFA = 'true';
process.env.THROTTLE_AUTH_PER_MINUTE = '100000';
process.env.THROTTLE_DEFAULT_PER_MINUTE = '100000';
process.env.CORS_ORIGINS = 'http://portal.test';
process.env.STORAGE_LOCAL_DIR = join(tmpdir(), `lumio-test-storage-${process.pid}`);
