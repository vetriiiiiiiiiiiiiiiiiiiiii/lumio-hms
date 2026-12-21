import { createPublicKey, randomBytes } from 'node:crypto';
import {
  CURVE25519_WEIERSTRASS as C, decodePoint, decryptWithSecret, encodePoint, encodeSpki, encryptForHiu, generateSenderKeys, onCurve, parsePublicKey,
  sharedSecret, type Point,
} from './fidelius';

/**
 * An independent stand-in for the HIU, written the way BouncyCastle works: plain affine Weierstrass
 * arithmetic with an unclamped random scalar d in [1, n). Nothing here reuses the X25519 shortcut.
 */
const P = C.p;
const m = (x: bigint) => ((x % P) + P) % P;
const inv = (x: bigint) => {
  let r = 1n, b = m(x), e = P - 2n;
  while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; }
  return r;
};
type Pt = Point | null;
function add(p: Pt, q: Pt): Pt {
  if (!p) return q;
  if (!q) return p;
  if (p.x === q.x && m(p.y + q.y) === 0n) return null;
  const l = p.x === q.x ? m((3n * p.x * p.x + C.a) * inv(2n * p.y)) : m((q.y - p.y) * inv(q.x - p.x));
  const x = m(l * l - p.x - q.x);
  return { x, y: m(l * (p.x - x) - p.y) };
}
function mul(k: bigint, p: Pt): Pt {
  let r: Pt = null, q = p;
  while (k > 0n) { if (k & 1n) r = add(r, q); q = add(q, q); k >>= 1n; }
  return r;
}
const G = { x: C.gx, y: C.gy };
const randScalar = () => (BigInt(`0x${randomBytes(40).toString('hex')}`) % (C.n - 1n)) + 1n;
const be32 = (x: bigint) => Buffer.from(x.toString(16).padStart(64, '0'), 'hex');

describe('ABDM data encryption (Fidelius)', () => {
  it('uses BouncyCastle\'s curve25519 parameters', () => {
    expect(C.a).toBe(0x2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa984914a144n);
    expect(C.b).toBe(0x7b425ed097b425ed097b425ed097b425ed097b425ed097b4260b5e9c7710c864n);
    expect(C.gx).toBe(0x2aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaad245an);
    expect(onCurve(C.gx, C.gy)).toBe(true);
    expect(mul(C.n, G)).toBeNull();
  });

  it('agrees on the shared secret with an unclamped Weierstrass key, both ways', () => {
    for (let i = 0; i < 5; i++) {
      const hip = generateSenderKeys();
      const hipPub = parsePublicKey(hip.publicKeyX509);
      const d = randScalar();
      const hiuPub = mul(d, G)!;
      const ours = sharedSecret(hip.privateKey, hiuPub);
      const theirs = be32(mul(d, hipPub)!.x);
      expect(ours.equals(theirs)).toBe(true);
    }
  });

  it('encrypts a bundle the HIU can decrypt with its own key', () => {
    const d = randScalar();
    const hiuPub = mul(d, G)!;
    const receiver = { keyValue: encodePoint(hiuPub).toString('base64'), nonce: randomBytes(32).toString('base64') };
    const hip = generateSenderKeys();
    const bundle = JSON.stringify({ resourceType: 'Bundle', type: 'document', note: 'பரிசோதனை ✓' });
    const ct = encryptForHiu(bundle, hip, receiver);
    const secret = be32(mul(d, parsePublicKey(hip.publicKeyX509))!.x);
    expect(decryptWithSecret(ct, secret, hip.nonce, receiver.nonce)).toBe(bundle);
    // A wrong nonce or a tampered byte fails the GCM tag instead of returning garbage.
    expect(() => decryptWithSecret(ct, secret, hip.nonce, randomBytes(32).toString('base64'))).toThrow();
    const bad = Buffer.from(ct, 'base64'); bad[0] = bad[0]! ^ 1;
    expect(() => decryptWithSecret(bad.toString('base64'), secret, hip.nonce, receiver.nonce)).toThrow();
  });

  it('writes a well-formed X.509 key with explicit parameters and reads raw, compressed and X.509 keys', () => {
    const p = mul(randScalar(), G)!;
    const spki = encodeSpki(p);
    expect(parsePublicKey(spki.toString('base64'))).toEqual(p);
    expect(parsePublicKey(encodePoint(p).toString('base64'))).toEqual(p);
    const compressed = Buffer.concat([Buffer.from([p.y & 1n ? 3 : 2]), be32(p.x)]);
    expect(decodePoint(compressed)).toEqual(p);
    // OpenSSL accepts it as an EC key on a custom prime curve.
    expect(createPublicKey({ key: spki, format: 'der', type: 'spki' }).asymmetricKeyType).toBe('ec');
  });

  it('rejects keys that are not points on the curve', () => {
    const p = mul(randScalar(), G)!;
    const off = Buffer.concat([Buffer.from([4]), be32(p.x), be32(m(p.y + 1n))]);
    expect(() => parsePublicKey(off.toString('base64'))).toThrow(/not on Curve25519/);
    expect(() => parsePublicKey(randomBytes(20).toString('base64'))).toThrow();
    expect(() => parsePublicKey('')).toThrow();
    const nist = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' }, format: 'jwk' });
    expect(() => parsePublicKey(nist.export({ format: 'der', type: 'spki' }).toString('base64'))).toThrow();
  });
});
