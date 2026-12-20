// Silent updates run only for signed, packaged Windows/macOS builds (node --test).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const { autoUpdateEnabled, readSignedFlag, startAutoUpdate } = createRequire(import.meta.url)('../dist-electron/auto-update.js');

test('only signed, packaged Windows and macOS builds update silently', () => {
  assert.equal(autoUpdateEnabled({ isPackaged: true, signed: true, platform: 'win32' }), true);
  assert.equal(autoUpdateEnabled({ isPackaged: true, signed: true, platform: 'darwin' }), true);
  assert.equal(autoUpdateEnabled({ isPackaged: true, signed: false, platform: 'win32' }), false);
  assert.equal(autoUpdateEnabled({ isPackaged: false, signed: true, platform: 'darwin' }), false);
  assert.equal(autoUpdateEnabled({ isPackaged: true, signed: true, platform: 'linux' }), false);
  assert.equal(autoUpdateEnabled({ isPackaged: true, signed: true, platform: 'win32', disabledByEnv: true }), false);
});

test('reads the signed flag from the packaged package.json, defaulting to unsigned', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lumio-signed-'));
  assert.equal(readSignedFlag(dir), false);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ lumioSigned: 'true' }));
  assert.equal(readSignedFlag(dir), false);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ lumioSigned: true }));
  assert.equal(readSignedFlag(dir), true);
  writeFileSync(join(dir, 'package.json'), '{not json');
  assert.equal(readSignedFlag(dir), false);
});

test('downloads in the background, reports the ready version, survives errors', async () => {
  const handlers = {};
  let checks = 0;
  const updater = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    on: (ev, cb) => { handlers[ev] = cb; },
    checkForUpdates: async () => { checks++; if (checks === 1) throw new Error('offline'); },
    quitAndInstall: () => {},
  };
  const ready = [];
  const stop = startAutoUpdate(updater, (v) => ready.push(v), 20);
  assert.equal(updater.autoDownload, true);
  assert.equal(updater.autoInstallOnAppQuit, true);
  await new Promise((r) => setTimeout(r, 70));
  stop();
  assert.ok(checks >= 2, 'keeps checking after an offline failure');
  handlers['update-downloaded']({ version: '0.4.0' });
  handlers.error(new Error('ignored'));
  assert.deepEqual(ready, ['0.4.0']);
});
