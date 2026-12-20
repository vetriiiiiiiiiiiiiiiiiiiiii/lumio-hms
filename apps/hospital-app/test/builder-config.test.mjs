// The installer config switches to signed, notarized, auto-updatable builds only when asked (node --test).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const load = (env) => {
  const saved = { mac: process.env.LUMIO_SIGN_MAC, win: process.env.LUMIO_SIGN_WIN };
  process.env.LUMIO_SIGN_MAC = env.mac ?? '';
  process.env.LUMIO_SIGN_WIN = env.win ?? '';
  const path = require.resolve('../electron-builder.config.cjs');
  delete require.cache[path];
  const cfg = require(path);
  process.env.LUMIO_SIGN_MAC = saved.mac ?? '';
  process.env.LUMIO_SIGN_WIN = saved.win ?? '';
  return cfg;
};

test('unsigned by default: ad-hoc mac identity, no notarization, dmg only, not marked signed', () => {
  const c = load({});
  assert.equal(c.extraMetadata.lumioSigned, false);
  assert.equal(c.mac.identity, '-');
  assert.equal(c.mac.notarize, false);
  assert.deepEqual(c.mac.target.map((t) => t.target), ['dmg']);
});

test('signed mac: hardened runtime, notarization, zip for updates, marked signed', () => {
  const c = load({ mac: '1' });
  assert.equal(c.extraMetadata.lumioSigned, true);
  assert.equal(c.mac.identity, undefined);
  assert.equal(c.mac.hardenedRuntime, true);
  assert.equal(c.mac.notarize, true);
  assert.deepEqual(c.mac.target.map((t) => t.target), ['dmg', 'zip']);
  assert.equal(c.mac.entitlements, 'build/entitlements.mac.plist');
});

test('signed windows build is marked signed; asset names never change (the website links to them)', () => {
  const c = load({ win: '1' });
  assert.equal(c.extraMetadata.lumioSigned, true);
  assert.equal(c.win.artifactName, 'Lumio-HMS-Setup.${ext}');
  assert.equal(load({}).mac.artifactName, 'Lumio-HMS.${ext}');
  assert.deepEqual(c.publish[0], { provider: 'github', owner: 'vetriiiiiiiiiiiiiiiiiiiiii', repo: 'lumio-hms', releaseType: 'release' });
});
