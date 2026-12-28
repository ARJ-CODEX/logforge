// LogForge fresh3 regressions (A.R.J): MiniMax fresh2 DO NOT SEND findings,
// each probe-verified against the 1.0.6 source before fixing.
// B1 bounded-quantifier ReDoS, B2 salvage not persisted,
// B3 preset false success. Behavioral where possible; static guards only
// for Electron-main/renderer wiring that cannot be imported outside
// Electron (labelled as such).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const root = path.join(import.meta.dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('B1: bounded variable quantifiers cannot backtrack catastrophically', () => {
  // Probe-verified on 1.0.6: six adjacent {0,20} hung >3s on 200 chars,
  // four adjacent {0,20} took 2.3s on one 4000-char line, four
  // \w{0,20}a segments took 2.4s, .{0,20}a x4 took 2.6s.
  for (const bad of [
    'a{0,20}'.repeat(6) + 'b',
    '.{0,20}'.repeat(6) + 'b',
    'a{0,20}a{0,20}b',
    '\\w{0,20}\\w{0,20}b',
    '\\w{0,20}a'.repeat(4) + '!',
    '.{0,20}a'.repeat(4) + 'b',
    'a?'.repeat(15) + 'b',
    '[^b]{0,20}a[^b]{0,20}b',
  ]) assert.equal(core.compileSafeRegex(bad).ok, false, bad);
  // Useful patterns with separators outside the atom alphabet stay legal.
  for (const ok of ['error.*timeout', '\\d+\\.\\d+', '[a-z]+@[a-z]+',
    '\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}', 'colou?r',
    '\\d{4}-\\d{2}-\\d{2}', 'a{0,20}ba{0,20}b', '\\w+@\\w+'])
    assert.equal(core.compileSafeRegex(ok).ok, true, ok);
  // Accepted patterns stay fast on a maximum-length hostile line.
  const entries = [{ at: 1700000000000, priority: 3, unit: 'ssh.service',
    pid: 42, message: 'a'.repeat(4000) }];
  const t0 = Date.now();
  assert.equal(core.filterBySearchTimed(entries, 'error.*timeout', 'regex', 500).entries.length, 0);
  assert.ok(Date.now() - t0 < 1000);
});

test('B1 mirror: renderer highlight regex applies the same rejections (static)', () => {
  const app = read('app.js');
  assert.match(app, /\+m\[2\] > \+m\[1\]/, 'variable bound counts in renderer');
  assert.match(app, /atomMatches/, 'matchable-separator check in renderer');
});

test('B2: salvaged user data is persisted at load (static main wiring)', () => {
  const main = read('main.js');
  const load = main.slice(main.indexOf('async function loadUserData'),
    main.indexOf('let userDataSaveChain'));
  assert.match(load, /saveUserDataNow\(salvaged\)/,
    'salvage is written back to user-data.json immediately');
  assert.match(load, /restoreBackupFile\(backupPath, userDataPath\(\)\)/,
    'original restored if persisting salvage fails');
  // The salvaged record itself must pass strict save validation, or the
  // persist step could never succeed.
  const salvaged = core.salvageUserData({
    presets: [{ name: 'keep' }, { name: '' }],
    alertRules: [{ name: 'bad', pattern: 'a{0,20}a{0,20}b', mode: 'regex' }],
    bookmarks: [], notifyAlerts: true,
  });
  assert.equal(salvaged.data.presets.length, 1);
  assert.equal(salvaged.data.alertRules.length, 0);
  assert.equal(core.validateUserData(salvaged.data).ok, true);
});

test('B3: preset apply/save claim success only for what actually happened (static)', () => {
  const app = read('app.js');
  assert.match(app, /if \(queryRunning\) return false;/,
    'busy query reports that it did not run');
  assert.match(app, /const ran = await runQuery\(\);/,
    'applyPreset waits for its own query');
  assert.match(app, /loaded into the controls, but its query did not run/,
    'honest status when the preset query was dropped');
  assert.match(app, /Saved preset “\$\{saved\.name\}”/,
    'save reports the stored sanitized/capped name');
  assert.match(app, /find\(x => x\.id === savedId\)/,
    'saved preset located by id, not by raw input name');
});
