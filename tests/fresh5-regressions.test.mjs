// LogForge fresh5 regressions (A.R.J): Qwen fresh4 DO NOT SEND findings
// regex bypass, highlight duplicates, Rust divergence, follow race,
// keyboard. Each case probe-verified against 1.0.8 first:
// (?:ab)+ab(?:ab)+ab(?:ab)+c timed out >3s on an 'ab'-repeated line;
// highlight 'x*' on 'abc' rendered 'aababc'; the Rust helper disagreed
// with JS statistics on duplicate keys / embedded field text / numeric
// fields / array lines; follow batches had no session identity; entry
// rows and dialogs were mouse-only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const root = path.join(import.meta.dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('regex: quantified group separated by its own text is refused', () => {
  for (const bad of [
    '(?:ab)+ab(?:ab)+ab(?:ab)+c', '(?:ab)*ab(?:ab)*ab(?:ab)*c',
    '(?:ba)+ba(?:ba)+ba(?:ba)+c', '(ab)+ab(ab)+c',
    '(?:abc)+abc(?:abc)+d', '(?:ab)+abab(?:ab)+c',
    '(?:aab)+aab(?:aab)+c', '(?:ab){1,}ab(?:ab){1,}c',
  ]) assert.equal(core.compileSafeRegex(bad).ok, false, bad);
  for (const ok of [
    '(ab)+cd(ef)+', 'error.*timeout', 'a+(b|c)d+', '(?:ab)+x(?:ab)+y',
    '\\d+\\.\\d+', '[a-z]+@[a-z]+',
  ]) assert.equal(core.compileSafeRegex(ok).ok, true, ok);
  // Renderer mirror stays byte-identical.
  const fn = s => s.slice(s.indexOf('function hasAdjacentQuantifiers(p) {'),
    s.indexOf('\nfunction hasUnsafeQuantifiedGroup(p) {'));
  assert.equal(fn(read('app.js')), fn(read('core.js')));
});

test('highlight: zero-length matches and case folds never duplicate text', () => {
  assert.deepEqual(core.findMatchRanges('abc', 'x*', 'regex'), []);
  assert.deepEqual(core.findMatchRanges('baa', 'a*', 'regex'), [[1, 3]]);
  assert.deepEqual(core.findMatchRanges('aİb', 'i̇', 'literal'), [[1, 2]]);
  assert.deepEqual(core.findMatchRanges('İ', 'İ', 'literal'), [[0, 1]]);
  assert.deepEqual(core.findMatchRanges('error and error', 'error', 'literal'),
    [[0, 5], [10, 15]]);
  // Renderer uses the same range logic and only ever appends each
  // character once (static guard against the old re-append loop).
  const app = read('app.js');
  assert.match(app, /function highlightRanges\(text, search, mode\)/);
  assert.doesNotMatch(app, /if \(m\.index > i\) parent\.appendChild/);
});

test('rust helper agrees with JS statistics on hostile journal JSON', () => {
  const lines = [
    '{"MESSAGE":"first","MESSAGE":"error second","PRIORITY":"3","_SYSTEMD_UNIT":"a.service","__REALTIME_TIMESTAMP":"1700000000000000"}',
    '{"MESSAGE":"x \\"PRIORITY\\":0 y","PRIORITY":6,"_SYSTEMD_UNIT":"a.service"}',
    '{"MESSAGE":"error","PRIORITY":"3.0","_SYSTEMD_UNIT":123}',
    '{"MESSAGE":12345,"PRIORITY":true,"_SYSTEMD_UNIT":"a.service"}',
    '["not","object"]',
    '{"MESSAGE":"' + '😀'.repeat(3000) + 'error","PRIORITY":"3"}',
    '{"MESSAGE":"hi\\u001b]unterminated osc error","PRIORITY":"3"}',
    '{"MESSAGE":"error","PRIORITY":"","_SYSTEMD_UNIT":"a.service"}',
    '{"MESSAGE":[104,105,32,101,114,114,111,114],"PRIORITY":"0x3","_COMM":"comm"}',
    '{"MESSAGE":"error","PRIORITY":null,"__REALTIME_TIMESTAMP":"1700000000000000.5"}',
    '{"MESSAGE":"error \\u001b[31mred\\u001b[0m","_SYSTEMD_UNIT":""}',
  ];
  const raw = lines.join('\n');
  const parsed = core.parseJournalJson(raw, 5000);
  assert.equal(parsed.bad, 0);
  const js = core.computeStats(parsed.entries, 'error');
  const rust = spawnSync(path.join(root, 'bin/logforge-scan'),
    ['error', '0'], { input: raw, encoding: 'utf8' });
  assert.equal(rust.status, 0, rust.stderr);
  const rs = JSON.parse(rust.stdout);
  // byHour is recomputed in JS in main (DST); everything else must match.
  assert.deepEqual({ ...rs, byHour: js.byHour }, js);
  assert.match(read('main.js'), /stats\.byHour = core\.computeStats/);
});

test('follow race: sessions are id-tagged end to end (static)', () => {
  const main = read('main.js'), app = read('app.js');
  assert.match(main, /id: \+\+followSeq/);
  assert.match(main, /lf:follow-batch', \{ id: state\.id/);
  assert.match(main, /lf:follow-ended', \{ id: state\.id \}/);
  assert.match(main, /lf:follow-alerts',\s*\{ id: state\.id/);
  assert.match(app, /data\.id !== state\.followId/);
  assert.match(app, /followQueued\.push\(\{ kind: 'ended', data \}\)/);
  assert.match(app, /if \(followStarting\) \{ followCancelStart = true; return; \}/);
  assert.match(app, /state\.followRunning \|\| followStarting/);
});

test('keyboard: rows, drawer, and dialogs are keyboard-operable (static)', () => {
  const app = read('app.js');
  assert.match(app, /row\.tabIndex = 0/);
  assert.match(app, /tr\.tabIndex = 0/);
  assert.match(app, /ev\.key === 'Enter' \|\| ev\.key === ' '/);
  assert.match(app, /detailReturnFocus/);
  assert.match(app, /e\.key !== 'Tab' \|\| \$\('detailModal'\)\.hidden/);
  assert.match(app, /Trap Tab between the two choices/);
  assert.match(app, /focusInside.*hamburger.*focus|hamburger'\)\.focus\(\)/s);
});
