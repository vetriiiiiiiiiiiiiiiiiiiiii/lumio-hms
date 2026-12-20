// Unit tests for the desktop update check and PDF naming (node --test). Runs on the compiled output.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const { isNewer, safePdfName } = createRequire(import.meta.url)('../dist-electron/update.js');

test('newer versions', () => {
  for (const [a, b] of [['0.3.0', '0.2.0'], ['1.0.0', '0.9.9'], ['0.2.10', '0.2.9'], ['v0.3.0', '0.2.0'], ['1.0.0', '1.0.0-beta'], ['1.0.0-rc.2', '1.0.0-rc.1']]) {
    assert.equal(isNewer(a, b), true, `${a} > ${b}`);
  }
});

test('not newer', () => {
  for (const [a, b] of [['0.2.0', '0.2.0'], ['0.1.9', '0.2.0'], ['1.0.0-beta', '1.0.0'], ['0.2', '0.1.0'], ['latest', '0.1.0'], ['', '0.1.0'], ['0.3.0', 'dev']]) {
    assert.equal(isNewer(a, b), false, `${a} !> ${b}`);
  }
});

test('safe PDF names', () => {
  assert.equal(safePdfName('Lab report LUM-LO-000001'), 'Lab report LUM-LO-000001.pdf');
  assert.equal(safePdfName('a/b\\c:d*e?f"g<h>i|j'), 'a-b-c-d-e-f-g-h-i-j.pdf');
  assert.equal(safePdfName('Invoice.PDF'), 'Invoice.pdf');
  assert.equal(safePdfName('  \u0007  '), 'document.pdf');
  assert.equal(safePdfName('x'.repeat(300)).length, 104);
});
