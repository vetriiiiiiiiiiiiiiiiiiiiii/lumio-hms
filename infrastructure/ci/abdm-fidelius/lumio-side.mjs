// Lumio's half of the BouncyCastle cross-check (see FideliusCheck.java). Uses the built API module.
//   node lumio-side.mjs encrypt <hiu.properties> <plain> <push.properties>
//   node lumio-side.mjs keygen <hip.properties> <hip-private.json>
//   node lumio-side.mjs decrypt <hip-private.json> <java-push.properties> <plain>
import { createPrivateKey } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const f = require('../../../apps/api/dist/abdm/fidelius.js');
const props = (file) => Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((l) => {
  const i = l.indexOf('=');
  return [l.slice(0, i), l.slice(i + 1).replace(/\\(.)/g, '$1')];
}));
const write = (file, o) => writeFileSync(file, Object.entries(o).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
const [cmd, a, b, c] = process.argv.slice(2);

if (cmd === 'encrypt') {
  const hiu = props(a);
  const keys = f.generateSenderKeys();
  write(c, { keyValue: keys.publicKeyX509, nonce: keys.nonce, content: f.encryptForHiu(readFileSync(b, 'utf8'), keys, { keyValue: hiu.publicKey, nonce: hiu.nonce }) });
} else if (cmd === 'keygen') {
  // Lumio as the receiver: publish a raw point (what an HIU sends), keep the private key.
  const keys = f.generateSenderKeys();
  write(a, { publicKey: f.encodePoint(f.parsePublicKey(keys.publicKeyX509)).toString('base64'), nonce: keys.nonce });
  writeFileSync(b, JSON.stringify({ jwk: keys.privateKey.export({ format: 'jwk' }), nonce: keys.nonce }));
} else if (cmd === 'decrypt') {
  const mine = JSON.parse(readFileSync(a, 'utf8'));
  const push = props(b);
  const secret = f.sharedSecret(createPrivateKey({ key: mine.jwk, format: 'jwk' }), f.parsePublicKey(push.keyValue));
  const plain = f.decryptWithSecret(push.content, secret, push.nonce, mine.nonce);
  if (plain !== readFileSync(c, 'utf8')) throw new Error('Lumio could not read what BouncyCastle encrypted');
  console.log(`Lumio decrypted BouncyCastle's push: OK (${plain.length} chars)`);
} else throw new Error(`unknown command ${cmd}`);
