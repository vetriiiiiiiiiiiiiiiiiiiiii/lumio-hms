// Limited offline saving queue (node --test). Runs on the compiled output.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const { OfflineQueue } = createRequire(import.meta.url)('../dist-electron/offline-queue.js');
const H = '11111111-2222-4333-8444-555555555555';
const A = '66666666-7777-4888-9999-000000000000';
const entry = (id, over = {}) => ({ id, kind: 'observation', label: `Vitals ${id}`, path: `/hospitals/${H}/admissions/${A}/observations`, body: { pulse: 80 }, userId: 'u1', ...over });

test('only vitals, notes and doses may wait for the connection', () => {
  assert.equal(OfflineQueue.kindOf('POST', `/hospitals/${H}/admissions/${A}/observations`), 'observation');
  assert.equal(OfflineQueue.kindOf('POST', `/hospitals/${H}/admissions/${A}/notes`), 'note');
  assert.equal(OfflineQueue.kindOf('POST', `/hospitals/${H}/admissions/${A}/administrations`), 'dose');
  for (const p of ['/appointments', '/billing/invoices/x/payments', '/pharmacy/dispensations', '/admissions', `/admissions/${A}/discharge`, `/admissions/${A}/medication-orders`]) {
    assert.equal(OfflineQueue.kindOf('POST', `/hospitals/${H}${p}`), null, p);
  }
  assert.equal(OfflineQueue.kindOf('PUT', `/hospitals/${H}/admissions/${A}/notes`), null);
});

test('stamps the time the entry was made, without overriding one given', () => {
  const now = Date.UTC(2026, 11, 20, 8, 0);
  assert.equal(OfflineQueue.stamp('observation', { pulse: 1 }, now).recordedAt, '2026-12-20T08:00:00.000Z');
  assert.equal(OfflineQueue.stamp('observation', { recordedAt: 'x' }, now).recordedAt, 'x');
  assert.equal(OfflineQueue.stamp('note', { text: 't' }, now).writtenAt, '2026-12-20T08:00:00.000Z');
  assert.equal(OfflineQueue.stamp('dose', { status: 'ADMINISTERED' }, now).administeredAt, '2026-12-20T08:00:00.000Z');
  assert.equal(OfflineQueue.stamp('dose', { status: 'WITHHELD' }, now).administeredAt, undefined);
});

test('sends in order, keeps refused entries for the nurse and stops when offline again', async () => {
  const q = new OfflineQueue();
  for (const id of ['a', 'b', 'c', 'd']) q.add(entry(id));
  const sent = [];
  await q.flush('u1', async (e) => {
    sent.push(e.id);
    if (e.id === 'b') return { rejected: 'This dose has already been recorded' };
    if (e.id === 'c') return { offline: true };
    return { ok: true };
  });
  assert.deepEqual(sent, ['a', 'b', 'c']);
  assert.deepEqual(q.all.map((e) => [e.id, e.state]), [['b', 'rejected'], ['c', 'waiting'], ['d', 'waiting']]);
  assert.equal(q.all[0].error, 'This dose has already been recorded');
  await q.flush('u1', async () => ({ ok: true }));
  assert.deepEqual(q.all.map((e) => e.id), ['b'], 'refused entries are never resent');
  q.dismiss('b');
  assert.equal(q.all.length, 0);
});

test("never sends another person's entries", async () => {
  const q = new OfflineQueue();
  q.add(entry('mine'));
  q.add(entry('theirs', { userId: 'u2' }));
  const sent = [];
  await q.flush('u1', async (e) => { sent.push(e.id); return { ok: true }; });
  assert.deepEqual(sent, ['mine']);
  assert.equal(q.waitingFor('u2'), 1);
});

test('entries older than 12 hours are not sent', async () => {
  const q = new OfflineQueue();
  q.add(entry('old'), 0);
  let sent = 0;
  await q.flush('u1', async () => { sent++; return { ok: true }; }, () => 13 * 3600_000);
  assert.equal(sent, 0);
  assert.equal(q.all[0].state, 'expired');
});

test('one sync at a time, and a limit on how much can wait', async () => {
  const q = new OfflineQueue(12 * 3600_000, 2);
  q.add(entry('a'));
  q.add(entry('b'));
  assert.throws(() => q.add(entry('c')), /Too many entries/);
  let calls = 0;
  const slow = async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return { ok: true }; };
  await Promise.all([q.flush('u1', slow), q.flush('u1', slow)]);
  assert.equal(calls, 2);
});

test('signing out clears everything', () => {
  const q = new OfflineQueue();
  q.add(entry('a'));
  let seen = -1;
  q.subscribe((e) => { seen = e.length; });
  q.clear();
  assert.equal(seen, 0);
});
