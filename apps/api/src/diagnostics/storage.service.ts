import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../common/config/env';

const KEY = /^[a-z-]+\/\d{4}\/\d{2}\/[0-9a-f-]{36}$/;

/** Where private files live. Keys are made by `put()` only. */
interface Driver {
  readonly name: 'local' | 's3';
  write(key: string, data: Buffer, sha256: string): Promise<void>;
  read(key: string): Promise<Readable | null>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

class LocalDriver implements Driver {
  readonly name = 'local' as const;
  constructor(readonly root: string) {}

  path(key: string) {
    const path = resolve(this.root, key);
    if (!path.startsWith(this.root + sep)) throw new Error('Invalid storage key');
    return path;
  }
  async write(key: string, data: Buffer) {
    const path = this.path(key);
    await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
    await writeFile(path, data, { mode: 0o600, flag: 'wx' });
  }
  async read(key: string) {
    return (await this.exists(key)) ? createReadStream(this.path(key)) : null;
  }
  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }
  async exists(key: string) {
    try {
      await stat(this.path(key));
      return true;
    } catch {
      return false;
    }
  }
  /** Every stored key, for copying to another store. */
  async keys(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        const p = join(dir, e.name);
        if (e.isDirectory()) await walk(p);
        else {
          const k = relative(this.root, p).split(sep).join('/');
          if (KEY.test(k)) out.push(k);
        }
      }
    };
    await walk(this.root);
    return out.sort();
  }
}

class S3Driver implements Driver {
  readonly name = 's3' as const;
  readonly client: S3Client;
  constructor(private readonly bucket: string, config: AppConfig) {
    this.client = new S3Client({
      region: config.S3_REGION,
      ...(config.S3_ENDPOINT ? { endpoint: config.S3_ENDPOINT } : {}),
      forcePathStyle: config.S3_FORCE_PATH_STYLE,
      // Only the checksums we send ourselves (SHA-256 below); several S3-compatible stores reject the
      // SDK's newer automatic CRC checksums.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId: config.S3_ACCESS_KEY_ID!, secretAccessKey: config.S3_SECRET_ACCESS_KEY! },
    });
    this.sse = config.S3_SERVER_SIDE_ENCRYPTION;
  }
  private readonly sse: boolean;

  async write(key: string, data: Buffer, sha256: string) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: 'application/octet-stream',
        // Integrity: the store rejects the upload if the bytes don't match.
        ChecksumSHA256: Buffer.from(sha256, 'hex').toString('base64'),
        // Never overwrite: keys are new UUIDs, and a stored file must not be replaced.
        IfNoneMatch: '*',
        ...(this.sse ? { ServerSideEncryption: 'AES256' as const } : {}),
      }),
    );
  }
  async read(key: string) {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return (res.Body as Readable | undefined) ?? null;
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }
  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  async exists(key: string) {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (e) {
      if (isNotFound(e)) return false;
      throw e;
    }
  }
  /** Every stored key (all pages). Throws if any page fails, so a partial list is never used. */
  async keys(): Promise<string[]> {
    const out: string[] = [];
    let token: string | undefined;
    do {
      const r = await this.client.send(new ListObjectsV2Command({ Bucket: this.bucket, ContinuationToken: token }));
      for (const o of r.Contents ?? []) if (o.Key && KEY.test(o.Key)) out.push(o.Key);
      token = r.IsTruncated ? r.NextContinuationToken : undefined;
    } while (token);
    return out.sort();
  }
}

function isNotFound(e: unknown) {
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
  return err?.name === 'NoSuchKey' || err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404;
}

/**
 * Private file storage for attachments, recordings and saved PDFs. Files are never public: the API
 * checks access and streams them. `STORAGE_DRIVER=local` writes under STORAGE_LOCAL_DIR on the server;
 * `STORAGE_DRIVER=s3` uses an S3-compatible bucket (keep it private; the API is the only reader).
 */
@Injectable()
export class StorageService {
  private readonly log = new Logger(StorageService.name);
  private readonly driver: Driver;
  readonly local: LocalDriver;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.local = new LocalDriver(isAbsolute(config.STORAGE_LOCAL_DIR) ? config.STORAGE_LOCAL_DIR : resolve(process.cwd(), config.STORAGE_LOCAL_DIR));
    this.driver = config.STORAGE_DRIVER === 's3' ? new S3Driver(config.S3_BUCKET!, config) : this.local;
  }

  get driverName() {
    return this.driver.name;
  }

  async put(prefix: string, data: Buffer): Promise<{ key: string; sha256: string; size: number }> {
    const now = new Date();
    const key = `${prefix}/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}`;
    check(key);
    const sha256 = createHash('sha256').update(data).digest('hex');
    await this.driver.write(key, data, sha256);
    return { key, sha256, size: data.length };
  }

  async open(key: string): Promise<Readable | null> {
    check(key);
    const stream = await this.driver.read(key);
    if (!stream) this.log.error(`Stored file missing for key ${key}`);
    return stream;
  }

  /** Deletes a stored file (retention). Missing files are not an error. */
  async remove(key: string): Promise<void> {
    check(key);
    await this.driver.delete(key);
  }

  /**
   * Copies every file from the server's disk to the configured S3 bucket (moving to S3). Files already
   * there are skipped, so it can be run again. Local files are left in place for the owner to remove.
   */
  async copyLocalToS3(log: (m: string) => void = () => undefined): Promise<{ copied: number; skipped: number; failed: number }> {
    if (this.driver.name !== 's3') throw new Error('Set STORAGE_DRIVER=s3 and the S3_* settings first');
    let copied = 0, skipped = 0, failed = 0;
    for (const key of await this.local.keys()) {
      try {
        if (await this.driver.exists(key)) {
          skipped++;
          continue;
        }
        const data = await readFile(this.local.path(key));
        await this.driver.write(key, data, createHash('sha256').update(data).digest('hex'));
        copied++;
      } catch (e) {
        failed++;
        log(`${key}: ${(e as Error).message}`);
      }
    }
    return { copied, skipped, failed };
  }

  /**
   * For the nightly backup when files live in S3: makes the local folder a copy of the bucket, so
   * the existing encrypted archive of that folder covers them. Objects never change, so present
   * files are kept; files no longer in the bucket (deleted by retention) are removed from the copy,
   * unless that would remove more than half of it, which points at a wrong bucket instead.
   */
  async mirrorS3ToLocal(log: (m: string) => void = () => undefined): Promise<{ downloaded: number; kept: number; removed: number; failed: number }> {
    if (this.driver.name !== 's3') throw new Error('Files are on this server already (STORAGE_DRIVER is not s3)');
    const s3 = this.driver as S3Driver;
    const remote = await s3.keys();
    const local = new Set(await this.local.keys());
    let downloaded = 0, kept = 0, removed = 0, failed = 0;
    for (const key of remote) {
      if (local.has(key)) {
        kept++;
        continue;
      }
      try {
        const body = await s3.read(key);
        if (!body) throw new Error('disappeared during the copy');
        const chunks: Buffer[] = [];
        for await (const c of body) chunks.push(Buffer.from(c as Uint8Array));
        await this.local.write(key, Buffer.concat(chunks));
        downloaded++;
      } catch (e) {
        failed++;
        log(`${key}: ${(e as Error).message}`);
      }
    }
    const inBucket = new Set(remote);
    const gone = [...local].filter((k) => !inBucket.has(k));
    if (gone.length && gone.length > Math.max(10, local.size / 2)) {
      log(`Not removing ${gone.length} of ${local.size} local copies: the bucket lists far fewer files than expected. Check the S3 settings.`);
      failed++;
    } else {
      for (const k of gone) {
        await this.local.delete(k);
        removed++;
      }
    }
    return { downloaded, kept, removed, failed };
  }
}

function check(key: string) {
  if (!KEY.test(key)) throw new Error('Invalid storage key');
}
