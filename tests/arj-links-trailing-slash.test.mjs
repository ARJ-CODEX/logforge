/* Regression: Electron normalizes root URLs to a trailing slash
   (https://arj-apps.pages.dev/), so the external-open allowlist must
   accept BOTH forms of each fixed A.R.J link and nothing else. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
const root = path.join(import.meta.dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

function allowlist() {
  const arrays = main.match(/\[[^\]]*arj-apps\.pages\.dev[^\]]*\]/g) || [];
  assert.equal(arrays.length, 1, 'exactly one A.R.J allowlist array');
  return [...arrays[0].matchAll(/['"](https:\/\/[^'"]+)['"]/g)].map(m => m[1]);
}

test('A.R.J icon allowlist accepts both trailing-slash forms', () => {
  const list = allowlist();
  for (const base of ['https://github.com/ARJ-CODEX',
    'https://arj-apps.pages.dev', 'https://arj-donate.pages.dev']) {
    assert.ok(list.includes(base), base + ' allowed');
    assert.ok(list.includes(base + '/'), base + '/ allowed (Electron-normalized)');
  }
});

test('A.R.J icon allowlist rejects lookalikes and other paths', () => {
  const list = allowlist();
  for (const bad of ['http://arj-apps.pages.dev/', 'https://arj-apps.pages.dev.evil.example/',
    'https://arj-apps.pages.dev/path', 'https://arj-apps.pages.dev/?x=1',
    'https://arj-donate.pages.dev//', 'https://github.com/ARJ-CODEX/other',
    'https://github.com/ARJ-CODEX2', 'https://example.com/'])
    assert.ok(!list.includes(bad), bad + ' not allowed');
  assert.match(main, /setWindowOpenHandler/);
});
