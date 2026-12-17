import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('permanent audit: query claim, unique settings temp, dropped/truncated honesty', () => {
  const main = read('main.js');
  assert.match(main, /if \(queryBusy\)/);
  assert.match(main, /flag: 'wx'/);
  assert.doesNotMatch(main, /settingsPath\(\) \+ '\.tmp'/);
  assert.match(main, /state\.dropped \+=/);
  assert.match(main, /exportTruncated/);
  assert.match(read('app.js'), /export truncated at 20000/);
});
