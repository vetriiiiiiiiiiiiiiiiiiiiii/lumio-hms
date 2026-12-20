import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import type { Test } from 'supertest';
import { StorageService } from '../src/diagnostics/storage.service';
import { OutboxWorker } from '../src/notifications/outbox.worker';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { FakeS3 } from './helpers/fake-s3';
import { actor, portalPatient, setupClinic } from './helpers/scheduling';

describe('S3-compatible file storage (e2e)', () => {
  const s3 = new FakeS3();
  let ctx: TestContext;
  let storage: StorageService;
  let localDir: string;
  const saved: Record<string, string | undefined> = {};
  const SETTINGS = ['STORAGE_DRIVER', 'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'S3_FORCE_PATH_STYLE', 'S3_REGION', 'STORAGE_LOCAL_DIR'];

  beforeAll(async () => {
    const url = await s3.start();
    localDir = await mkdtemp(join(tmpdir(), 'lumio-local-'));
    for (const k of SETTINGS) saved[k] = process.env[k];
    Object.assign(process.env, { STORAGE_DRIVER: 's3', S3_ENDPOINT: url, S3_BUCKET: 'lumio-private', S3_ACCESS_KEY_ID: 'test-access-key', S3_SECRET_ACCESS_KEY: 'test-secret-key-not-real', S3_FORCE_PATH_STYLE: 'true', S3_REGION: 'ap-south-1', STORAGE_LOCAL_DIR: localDir });
    ctx = await createTestApp();
    storage = ctx.app.get(StorageService);
  });
  afterAll(async () => {
    await ctx.close();
    await s3.stop();
    for (const k of SETTINGS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('stores privately, signed, encrypted at rest, with a checksum, and reads back', async () => {
    const r = await storage.put('documents', Buffer.from('hello pdf'));
    expect(storage.driverName).toBe('s3');
    const obj = s3.objects.get(`lumio-private/${r.key}`)!;
    expect(obj.body.toString()).toBe('hello pdf');
    expect(obj.headers['x-amz-server-side-encryption']).toBe('AES256');
    expect(obj.headers['if-none-match']).toBe('*');
    expect(obj.headers['x-amz-checksum-sha256']).toBe(Buffer.from(r.sha256, 'hex').toString('base64'));
    expect(obj.headers['x-amz-acl']).toBeUndefined();
    expect(await text((await storage.open(r.key))!)).toBe('hello pdf');
  });

  it('reports a missing file as missing, deletes for retention, and rejects bad keys', async () => {
    const r = await storage.put('radiology', Buffer.from('x'));
    await storage.remove(r.key);
    expect(await storage.open(r.key)).toBeNull();
    await expect(storage.open('../etc/passwd')).rejects.toThrow('Invalid storage key');
    await expect(storage.open('documents/2026/12/not-a-uuid')).rejects.toThrow('Invalid storage key');
  });

  it('a store that fails makes the save fail (nothing silently lost)', async () => {
    s3.failNext = 5;
    await expect(storage.put('documents', Buffer.from('x'))).rejects.toThrow();
    s3.failNext = 0;
  });

  it('saved PDF copies go to the bucket and download through the API', async () => {
    const c = await setupClinic(ctx);
    const billing = await actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId: c.hospA.id, roles: ['BILLING_STAFF'] }] }));
    const p = await portalPatient(ctx);
    const H = `${API}/hospitals/${c.hospA.id}`;
    const visit = (await ctx.http().post(`${H}/appointments`).set(c.reception.auth()).send({ patientId: p.patientId, doctorStaffId: c.doctor.staffId, departmentId: c.cardio.id, source: 'WALK_IN' }).expect(201)).body.visit.id;
    const inv = (await ctx.http().post(`${H}/billing/invoices`).set(billing.auth()).send({ patientId: p.patientId, visitId: visit }).expect(201)).body.id;
    await ctx.http().post(`${H}/billing/invoices/${inv}/finalize`).set(billing.auth()).expect(201);
    await ctx.app.get(OutboxWorker).drain();
    const doc = await ctx.prisma.document.findFirstOrThrow({ where: { patientId: p.patientId, kind: 'INVOICE' } });
    expect(s3.objects.has(`lumio-private/${doc.storageKey}`)).toBe(true);
    const bin = (r: Test) => r.buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (d: Buffer) => b.push(d)); res.on('end', () => cb(null, Buffer.concat(b))); });
    const res = await bin(ctx.http().get(`${API}/patients/me/documents/${doc.id}/download`).set(p.auth())).expect(200);
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('copies files from the server disk to the bucket, once', async () => {
    const key = 'documents/2025/01/11111111-2222-4333-8444-555555555555';
    await mkdir(join(localDir, 'documents/2025/01'), { recursive: true });
    await writeFile(join(localDir, key), 'old file');
    await writeFile(join(localDir, 'documents/2025/01/stray.txt'), 'not ours');
    expect(await storage.copyLocalToS3()).toEqual({ copied: 1, skipped: 0, failed: 0 });
    expect(s3.objects.get(`lumio-private/${key}`)!.body.toString()).toBe('old file');
    expect(await storage.copyLocalToS3()).toEqual({ copied: 0, skipped: 1, failed: 0 });
  });

  it('mirrors the bucket to the server disk for the nightly backup, across pages', async () => {
    const { rm, readFile, readdir } = await import('node:fs/promises');
    await rm(localDir, { recursive: true, force: true });
    const inBucket = [...s3.objects.keys()].filter((k) => k.startsWith('lumio-private/')).map((k) => k.slice('lumio-private/'.length));
    expect(inBucket.length).toBeGreaterThan(2); // more than one page
    const first = await storage.mirrorS3ToLocal();
    expect(first).toEqual({ downloaded: inBucket.length, kept: 0, removed: 0, failed: 0 });
    for (const k of inBucket) expect((await readFile(join(localDir, k))).equals(s3.objects.get(`lumio-private/${k}`)!.body)).toBe(true);
    expect(await storage.mirrorS3ToLocal()).toEqual({ downloaded: 0, kept: inBucket.length, removed: 0, failed: 0 });

    // Retention deleted a file from the bucket: the backup copy goes too.
    await storage.remove(inBucket[0]!);
    expect(await storage.mirrorS3ToLocal()).toMatchObject({ removed: 1, failed: 0 });
    await expect(readFile(join(localDir, inBucket[0]!))).rejects.toThrow();
    void readdir;
  });

  it('never trusts a partial or suspicious bucket listing', async () => {
    const { readdir } = await import('node:fs/promises');
    const count = async () => (await readdir(localDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).length;
    // Extra local copies so the "remove more than half" guard has something to protect.
    for (let i = 0; i < 12; i++) await storage.put('documents', Buffer.from(`f${i}`));
    await storage.mirrorS3ToLocal();
    const files = await count();
    // A listing that keeps failing (the SDK retries): nothing local changes.
    s3.failNext = 10;
    await expect(storage.mirrorS3ToLocal()).rejects.toThrow();
    s3.failNext = 0;
    expect(await count()).toBe(files);
    // The bucket suddenly lists nothing (wrong bucket or keys): local copies are kept, and it says so.
    const all = new Map(s3.objects);
    for (const k of all.keys()) if (k.startsWith('lumio-private/')) s3.objects.delete(k);
    expect(await storage.mirrorS3ToLocal()).toMatchObject({ removed: 0, failed: 1 });
    expect(await count()).toBe(files);
    for (const [k, v] of all) s3.objects.set(k, v);
  });
});
