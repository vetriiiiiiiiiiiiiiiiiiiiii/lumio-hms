// Offline mode cache (node --test). Runs on the compiled output.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const { OfflineCache, OfflineStatus } = createRequire(import.meta.url)('../dist-electron/offline-cache.js');

test('only reads are cached, never sign-in or files', () => {
  assert.equal(OfflineCache.cacheable('GET', '/hospitals/h/appointments?date=2026-12-20'), true);
  assert.equal(OfflineCache.cacheable('POST', '/hospitals/h/appointments'), false);
  assert.equal(OfflineCache.cacheable('PATCH', '/hospitals/h/x'), false);
  assert.equal(OfflineCache.cacheable('GET', '/auth/me'), false);
  assert.equal(OfflineCache.cacheable('GET', '/auth/sessions'), false);
  assert.equal(OfflineCache.cacheable('GET', '/hospitals/h/documents/d/download'), false);
  assert.equal(OfflineCache.cacheable('GET', '/hospitals/h/documents/d/download?x=1'), false);
});

test('keeps the newest entries up to the limit', () => {
  const c = new OfflineCache(3);
  for (const k of ['a', 'b', 'c', 'd']) c.put(k, k);
  assert.equal(c.size, 3);
  assert.equal(c.get('a'), null);
  c.get('b');
  c.put('b', 'b2');
  c.put('e', 'e');
  assert.equal(c.get('c'), null, 'least recently saved goes first');
  assert.equal(c.get('b').body, 'b2');
});

test('old copies are dropped instead of shown', () => {
  const c = new OfflineCache(10, 1000);
  c.put('x', 1, 0);
  assert.equal(c.get('x', 999).body, 1);
  assert.equal(c.get('x', 1001), null);
  assert.equal(c.size, 0);
});

test('clear empties everything (sign-out)', () => {
  const c = new OfflineCache();
  c.put('x', { patient: 'p' });
  c.clear();
  assert.equal(c.size, 0);
});

test('status reports the oldest copy on screen and recovers', () => {
  const s = new OfflineStatus();
  const seen = [];
  s.subscribe((v) => seen.push(v));
  s.failed(5000);
  s.failed(3000);
  s.failed(9000);
  s.failed(null);
  assert.deepEqual(s.current, { offline: true, showingSavedFrom: 3000 });
  s.online();
  assert.deepEqual(s.current, { offline: false });
  s.online();
  assert.equal(seen.length, 6, 'no repeat event when already online');
});
