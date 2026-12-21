/**
 * ABDM health-data encryption ("Fidelius"), as NHA's own HIP/HIU sample code does it
 * (github.com/NHA-ABDM/ABDM-wrapper, EncryptionService / DecryptionManager):
 *
 *  - ECDH on Curve25519 in short Weierstrass form (BouncyCastle `CustomNamedCurves.getByName("curve25519")`),
 *    shared secret = x-coordinate of the shared point, 32 bytes big-endian.
 *  - xor = senderNonce[i] ^ receiverNonce[i % receiverNonce.length] (both 32 random bytes, base64).
 *  - AES key = HKDF-SHA256(ikm = shared secret, salt = xor[0..20], no info), 32 bytes.
 *  - IV = last 12 bytes of xor. AES-256-GCM with a 128-bit tag appended; output base64.
 *  - The receiver (HIU) publishes its key as a raw EC point; the HIP answers with an X.509
 *    SubjectPublicKeyInfo (explicit curve parameters), which is what the HIU sample code parses.
 *
 * The Weierstrass curve is isomorphic to X25519's Montgomery curve (x = u + A/3), so the scalar work
 * is done by Node's own constant-time X25519 with a freshly generated (clamped) key; only the
 * coordinate conversion and point checks happen here.
 */
import { createCipheriv, createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from 'node:crypto';

const P = 2n ** 255n - 19n;
const MONT_A = 486662n;
const mod = (x: bigint) => ((x % P) + P) % P;
function pow(b: bigint, e: bigint): bigint {
  let r = 1n;
  b = mod(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}
const inv = (x: bigint) => pow(x, P - 2n);
/** A/3: the shift between the Montgomery u and the Weierstrass x coordinate. */
const DELTA = mod(MONT_A * inv(3n));

export const CURVE25519_WEIERSTRASS = {
  p: P,
  a: mod((3n - MONT_A * MONT_A) * inv(3n)),
  b: mod((2n * MONT_A ** 3n - 9n * MONT_A) * inv(27n)),
  gx: mod(9n + DELTA),
  gy: 0x20ae19a1b8a086b4e01edd2c7748d14c923d4d7e6d7c61b229e9c5a27eced3d9n,
  n: 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn,
  h: 8n,
} as const;
const C = CURVE25519_WEIERSTRASS;

export const KEY_PARAMETERS = 'Curve25519/32byte random key';

const toBe32 = (x: bigint) => Buffer.from(x.toString(16).padStart(64, '0'), 'hex');
const fromBe = (b: Uint8Array) => BigInt(`0x${Buffer.from(b).toString('hex') || '0'}`);
const toLe32 = (x: bigint) => Buffer.from(toBe32(x)).reverse();
const fromLe = (b: Uint8Array) => fromBe(Buffer.from(b).reverse());

const rhs = (x: bigint) => mod(x * x * x + C.a * x + C.b);
export const onCurve = (x: bigint, y: bigint) => x < P && y < P && mod(y * y) === rhs(x);

function sqrt(v: bigint): bigint | null {
  // p ≡ 5 (mod 8)
  let r = pow(v, (P + 3n) / 8n);
  if (mod(r * r) !== mod(v)) r = mod(r * pow(2n, (P - 1n) / 4n));
  return mod(r * r) === mod(v) ? r : null;
}

export interface Point { x: bigint; y: bigint }

/** Raw SEC1 point: 04||X||Y, or compressed 02/03||X. */
export function decodePoint(raw: Uint8Array): Point {
  const b = Buffer.from(raw);
  if (b.length === 65 && b[0] === 4) {
    const p = { x: fromBe(b.subarray(1, 33)), y: fromBe(b.subarray(33)) };
    if (!onCurve(p.x, p.y)) throw new Error('public key is not on Curve25519');
    return p;
  }
  if (b.length === 33 && (b[0] === 2 || b[0] === 3)) {
    const x = fromBe(b.subarray(1));
    let y = x < P ? sqrt(rhs(x)) : null;
    if (y === null) throw new Error('public key is not on Curve25519');
    if ((y & 1n) !== BigInt(b[0] & 1)) y = mod(-y);
    return { x, y };
  }
  throw new Error('unsupported public key encoding');
}
export const encodePoint = (p: Point) => Buffer.concat([Buffer.from([4]), toBe32(p.x), toBe32(p.y)]);

// ---- Minimal DER, enough for an EC SubjectPublicKeyInfo with explicit parameters -------------
type Tlv = { tag: number; body: Buffer };
function readTlv(b: Buffer, at: number): Tlv & { end: number } {
  const tag = b[at];
  let len = b[at + 1];
  let off = at + 2;
  if (tag === undefined || len === undefined) throw new Error('truncated DER');
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n < 1 || n > 3) throw new Error('bad DER length');
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | (b[off + i] ?? 0);
    off += n;
  }
  if (off + len > b.length) throw new Error('truncated DER');
  return { tag, body: b.subarray(off, off + len), end: off + len };
}
function children(seq: Buffer): Tlv[] {
  const out: Tlv[] = [];
  for (let at = 0; at < seq.length; ) {
    const t = readTlv(seq, at);
    out.push(t);
    at = t.end;
  }
  return out;
}
function derLen(n: number) {
  if (n < 0x80) return Buffer.from([n]);
  const hex = n.toString(16);
  const bytes = Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex');
  return Buffer.concat([Buffer.from([0x80 | bytes.length]), bytes]);
}
const der = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
};
const derInt = (x: bigint) => {
  const h = x.toString(16);
  let b = Buffer.from(h.length % 2 ? `0${h}` : h, 'hex');
  if (b[0]! & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return der(0x02, b);
};
const OID_EC_PUBLIC_KEY = Buffer.from('06072a8648ce3d0201', 'hex'); // 1.2.840.10045.2.1
const OID_PRIME_FIELD = Buffer.from('06072a8648ce3d0101', 'hex'); // 1.2.840.10045.1.1

/** X.509 SubjectPublicKeyInfo with explicit Curve25519 (Weierstrass) parameters, as BouncyCastle writes it. */
export function encodeSpki(p: Point): Buffer {
  const params = der(0x30,
    derInt(1n),
    der(0x30, OID_PRIME_FIELD, derInt(C.p)),
    der(0x30, der(0x04, toBe32(C.a)), der(0x04, toBe32(C.b))),
    der(0x04, encodePoint({ x: C.gx, y: C.gy })),
    derInt(C.n),
    derInt(C.h),
  );
  return der(0x30, der(0x30, OID_EC_PUBLIC_KEY, params), der(0x03, Buffer.from([0]), encodePoint(p)));
}

/** A peer key as ABDM sends it: base64 of either a raw point or an X.509 SubjectPublicKeyInfo. */
export function parsePublicKey(base64: string): Point {
  const b = Buffer.from(base64, 'base64');
  if (b.length === 0) throw new Error('empty public key');
  if (b[0] !== 0x30) return decodePoint(b);
  const top = readTlv(b, 0);
  const [alg, bits] = children(top.body);
  if (!alg || alg.tag !== 0x30 || !bits || bits.tag !== 0x03) throw new Error('not a SubjectPublicKeyInfo');
  const [oid, params] = children(alg.body);
  if (!oid || !Buffer.from(der(0x06, oid.body)).equals(OID_EC_PUBLIC_KEY)) throw new Error('not an EC public key');
  if (!params || params.tag !== 0x30) throw new Error('named curves are not supported; Curve25519 keys carry explicit parameters');
  const [, field, curve] = children(params.body);
  const prime = field && children(field.body)[1];
  const ab = curve ? children(curve.body) : [];
  if (!prime || fromBe(prime.body) !== C.p || !ab[0] || !ab[1] || fromBe(ab[0].body) !== C.a || fromBe(ab[1].body) !== C.b) {
    throw new Error('public key is not on Curve25519');
  }
  if (bits.body[0] !== 0) throw new Error('bad public key bit string');
  return decodePoint(bits.body.subarray(1));
}

// ---- Key agreement ----------------------------------------------------------------------------
export interface SenderKeys {
  privateKey: KeyObject;
  /** Our public key, as the X.509 SubjectPublicKeyInfo the HIU parses, base64. */
  publicKeyX509: string;
  /** 32 random bytes, base64. */
  nonce: string;
}

function x25519Public(u: bigint): KeyObject {
  return createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: toLe32(u).toString('base64url') }, format: 'jwk' });
}

/** A fresh key pair and nonce for one data transfer. */
export function generateSenderKeys(): SenderKeys {
  const { privateKey, publicKey } = generateKeyPairSync('x25519');
  const u = fromLe(Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url'));
  const x = mod(u + DELTA);
  const y = sqrt(rhs(x));
  if (y === null) throw new Error('key generation failed');
  return { privateKey, publicKeyX509: encodeSpki({ x, y }).toString('base64'), nonce: randomBytes(32).toString('base64') };
}

/** ECDH shared secret: the shared point's x-coordinate, 32 bytes big-endian (BouncyCastle's "ECDH"). */
export function sharedSecret(privateKey: KeyObject, peer: Point): Buffer {
  const u = mod(peer.x - DELTA);
  const s = fromLe(diffieHellman({ privateKey, publicKey: x25519Public(u) }));
  if (s === 0n) throw new Error('weak public key');
  return toBe32(mod(s + DELTA));
}

function xorNonces(senderNonce: string, receiverNonce: string): Buffer {
  const s = Buffer.from(senderNonce, 'base64');
  const r = Buffer.from(receiverNonce, 'base64');
  if (s.length < 32 || r.length === 0) throw new Error('nonces must be 32 bytes');
  return Buffer.from(s.map((v, i) => v ^ r[i % r.length]!));
}

function keyAndIv(secret: Buffer, senderNonce: string, receiverNonce: string) {
  const x = xorNonces(senderNonce, receiverNonce);
  const key = Buffer.from(hkdfSync('sha256', secret, x.subarray(0, 20), Buffer.alloc(0), 32));
  return { key, iv: x.subarray(x.length - 12) };
}

/** Encrypts one FHIR bundle for the HIU. */
export function encryptForHiu(plaintext: string, sender: SenderKeys, receiver: { keyValue: string; nonce: string }): string {
  const { key, iv } = keyAndIv(sharedSecret(sender.privateKey, parsePublicKey(receiver.keyValue)), sender.nonce, receiver.nonce);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const out = Buffer.concat([c.update(plaintext, 'utf8'), c.final(), c.getAuthTag()]);
  return out.toString('base64');
}

/** The reverse, given the shared secret: used by tests standing in for an HIU. */
export function decryptWithSecret(ciphertext: string, secret: Buffer, senderNonce: string, receiverNonce: string): string {
  const { key, iv } = keyAndIv(secret, senderNonce, receiverNonce);
  const b = Buffer.from(ciphertext, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(b.subarray(b.length - 16));
  return Buffer.concat([d.update(b.subarray(0, b.length - 16)), d.final()]).toString('utf8');
}
