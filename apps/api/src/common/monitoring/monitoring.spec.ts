import { scrubStack, scrubText } from './scrub';
import { authHeader, buildEnvelope, parseDsn } from './sentry';

describe('scrubText', () => {
  it.each([
    ['email', 'User kamala.devi@example.in not found', 'kamala.devi@example.in'],
    ['Indian mobile with +91', 'phone +91 98765 43210 already used', '98765 43210'],
    ['plain 10-digit mobile', 'duplicate 9876543210', '9876543210'],
    ['Aadhaar-like number', 'id 2345 6789 0123 invalid', '2345 6789 0123'],
    ['card-like number', 'card 4111111111111111 declined', '4111111111111111'],
    ['global patient id', 'patient LUM-P-000123 merged', 'LUM-P-000123'],
    ['visit id', 'visit LUM-V-004567 closed', 'LUM-V-004567'],
    ['JWT', 'bad token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk', 'eyJhbGciOiJIUzI1NiJ9'],
    ['bearer credential', 'header Bearer abcdef1234567890xyz', 'abcdef1234567890xyz'],
    ['API key', 'resend key re_abcdefgh12345678 rejected', 're_abcdefgh12345678'],
    ['argon2 hash', 'hash $argon2id$v=19$m=65536,t=3,p=4$abc$def leaked', '$argon2id$v=19'],
    ['password field', 'body {"password":"hunter2-secret"}', 'hunter2-secret'],
    ['PAN', 'PAN ABCDE1234F on file', 'ABCDE1234F'],
  ])('removes a %s', (_l, input, secret) => {
    const out = scrubText(input);
    expect(out).not.toContain(secret);
  });

  it('keeps ordinary diagnostic text', () => {
    expect(scrubText('Invalid `prisma.invoice.create()` invocation: Unique constraint failed on the fields: (`number`)')).toContain('Unique constraint failed');
    expect(scrubText('connect ECONNREFUSED 127.0.0.1:5432')).toContain('ECONNREFUSED');
  });

  it('limits length', () => {
    expect(scrubText('x'.repeat(5000), 100)).toHaveLength(101);
  });
});

describe('scrubStack', () => {
  it('keeps frames, drops home directories and personal data in the first line', () => {
    const stack = 'Error: no patient for ravi@x.in\n    at PatientsService.find (/Users/someone/hms/apps/api/dist/patients.js:10:5)\n    at async Promise.all (index 0)\nconst secret = 1;';
    const out = scrubStack(stack)!;
    expect(out).not.toContain('ravi@x.in');
    expect(out).not.toContain('/Users/someone');
    expect(out).toContain('PatientsService.find');
    expect(out).not.toContain('const secret');
  });
  it('returns undefined for no stack', () => {
    expect(scrubStack(undefined)).toBeUndefined();
  });
});

describe('Sentry envelope', () => {
  it('parses a DSN', () => {
    expect(parseDsn('https://abc123@o1.ingest.sentry.io/4500')).toEqual({ endpoint: 'https://o1.ingest.sentry.io/api/4500/envelope/', publicKey: 'abc123', host: 'o1.ingest.sentry.io', projectId: '4500' });
  });
  it.each([undefined, '', 'not a url', 'https://o1.ingest.sentry.io/4500', 'https://abc@o1.ingest.sentry.io/', 'ftp://abc@host/1', 'https://abc@host/project'])('rejects %j', (dsn) => {
    expect(parseDsn(dsn)).toBeUndefined();
  });
  it('builds a scrubbed envelope with no request, user or IP data', () => {
    const dsn = parseDsn('https://abc123@sentry.example/42')!;
    const env = buildEnvelope(dsn, { source: 'api', code: 'INTERNAL_ERROR', message: 'failed for asha@x.in 9876543210', errorName: 'TypeError', stack: 'TypeError: x\n    at f (/srv/app/dist/a.js:1:2)\n    at g (/srv/app/node_modules/x/b.js:3:4)', requestId: '1b4e28ba-2fa1-11d2-883f-0016d3cca427', route: '/hospitals/:hospitalId/patients', method: 'POST' }, { environment: 'production', release: 'abc1234' }, new Date('2026-12-20T00:00:00Z'));
    const [header, item, eventLine] = env.split('\n');
    expect(JSON.parse(header!)).toMatchObject({ dsn: 'https://abc123@sentry.example/42' });
    expect(JSON.parse(item!)).toEqual({ type: 'event' });
    const event = JSON.parse(eventLine!);
    expect(event).toMatchObject({ level: 'error', environment: 'production', release: 'abc1234', tags: { source: 'api', code: 'INTERNAL_ERROR', route: '/hospitals/:hospitalId/patients', method: 'POST' } });
    expect(event.exception.values[0].type).toBe('TypeError');
    expect(event.exception.values[0].value).not.toMatch(/asha@x\.in|9876543210/);
    const frames = event.exception.values[0].stacktrace.frames;
    expect(frames).toHaveLength(2);
    expect(frames[1]).toMatchObject({ function: 'f', lineno: 1, in_app: true });
    expect(frames[0]).toMatchObject({ function: 'g', in_app: false });
    for (const k of ['user', 'request', 'breadcrumbs']) expect(event[k]).toBeUndefined();
    expect(event.contexts.trace.trace_id).toHaveLength(32);
  });
  it('builds the auth header', () => {
    expect(authHeader(parseDsn('https://k@h/1')!)).toBe('Sentry sentry_version=7, sentry_client=lumio-hms/1.0, sentry_key=k');
  });
});
