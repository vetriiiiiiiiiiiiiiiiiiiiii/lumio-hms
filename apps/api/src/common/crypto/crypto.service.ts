import { Inject, Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash, needsRehash, verify } from 'argon2';
import { APP_CONFIG, type AppConfig } from '../config/env';

/** Argon2id parameters (OWASP Password Storage Cheat Sheet baseline). */
const ARGON2_OPTIONS = { type: 2 as const, memoryCost: 19456, timeCost: 2, parallelism: 1 };

@Injectable()
export class CryptoService {
  private readonly fieldKey: Buffer;
  /** Pre-computed hash used to equalize timing when the user does not exist. */
  private dummyHash: Promise<string>;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.fieldKey = Buffer.from(config.FIELD_ENCRYPTION_KEY, 'base64');
    this.dummyHash = hash(randomBytes(16).toString('hex'), ARGON2_OPTIONS);
  }

  hashPassword(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  async verifyPassword(passwordHash: string | null, password: string): Promise<boolean> {
    if (!passwordHash) {
      await verify(await this.dummyHash, password).catch(() => false);
      return false;
    }
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  passwordNeedsRehash(passwordHash: string): boolean {
    return needsRehash(passwordHash, ARGON2_OPTIONS);
  }

  /** 256-bit URL-safe random token for refresh/reset/verification links. */
  randomToken(): string {
    return randomBytes(32).toString('base64url');
  }

  /** Tokens are high-entropy, so a fast hash is appropriate (no need for a password KDF). */
  sha256(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  safeEqual(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && timingSafeEqual(ab, bb);
  }

  /** AES-256-GCM. Output: v1.<iv>.<tag>.<ciphertext> (base64url). */
  encryptField(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.fieldKey, iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
  }

  decryptField(payload: string): string {
    const [version, iv, tag, ct] = payload.split('.');
    if (version !== 'v1' || !iv || !tag || !ct) throw new Error('Unsupported encrypted field format');
    const decipher = createDecipheriv('aes-256-gcm', this.fieldKey, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
  }
}
