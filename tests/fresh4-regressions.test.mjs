// LogForge fresh4 regressions (A.R.J): Qwen fresh3 DO NOT SEND findings
// H1 regex bypass, H2 missing files/tests in dump, M1 backup rename,
// M2 alert name, L1-L5. Each case probe-verified against 1.0.7 first:
// a+(a)a+(a)a+(a)b hung >60s on a 2000-char line; a+\u0061a+b and
// \u0061+(a)\u0061+b timed out at 5s; named backreference was accepted;
// duplicate alert rule names were accepted; corrupt-backup rename could
// overwrite an existing backup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const root = path.join(import.meta.dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('H1: group/alternation/escape separators cannot bypass regex safety', () => {
  for (const bad of [
    'a+(a)a+(a)a+(a)b', 'a+(a|b)a+(a|b)b', '[a]+(a)[a]+b',
    'a+\\u0061a+b', '\\u0061+(a)\\u0061+b', 'a+\\x61a+b', 'a+\\141a+b',
    'a+.a+b', 'a+[a]a+b', '(?<x>a+)\\k<x>b', 'a+(?:a)a+b',
    '\\w+(a)\\w+(a)b', 'a+(a|bb)a+b',
  ]) assert.equal(core.compileSafeRegex(bad).ok, false, bad);
  for (const ok of [
    'error.*timeout', '\\d+\\.\\d+', '[a-z]+@[a-z]+', 'a+(b|c)d+',
    '(ab)+cd(ef)+', 'failed|denied', 'error+|warn+', 'colou?r',
    '\\d{4}-\\d{2}-\\d{2}', 'a{0,20}ba{0,20}b', '\\w+@\\w+',
    '(?<n>ab)+', '[(]+x', '\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}',
  ]) assert.equal(core.compileSafeRegex(ok).ok, true, ok);
  // Accepted patterns stay fast on a maximum-length hostile line.
  const entries = [{ at: 1700000000000, priority: 3, unit: 'ssh.service',
    pid: 42, message: 'a'.repeat(4000) }];
  const t0 = Date.now();
  core.filterBySearchTimed(entries, 'a+(b|c)d+', 'regex', 500);
  assert.ok(Date.now() - t0 < 1000);
});

test('H1 mirror: renderer highlight regex is identical (static)', () => {
  const app = read('app.js'), coreSrc = read('core.js');
  const fn = s => s.slice(s.indexOf('function hasAdjacentQuantifiers(p) {'),
    s.indexOf('\nfunction hasUnsafeQuantifiedGroup(p) {'));
  assert.equal(fn(app), fn(coreSrc), 'renderer mirror must not drift');
  assert.match(app, /\\\\k</, 'named backreference refused in renderer');
});

test('M2: duplicate alert rule names refused, salvage drops the copy', () => {
  const dup = core.validateUserData({ alertRules: [
    { id: 'r1', name: 'Disk full', pattern: 'no space' },
    { id: 'r2', name: 'disk FULL', pattern: 'ENOSPC' }] });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /Duplicate alert rule name/);
  const salvaged = core.salvageUserData({ alertRules: [
    { id: 'r1', name: 'Disk full', pattern: 'no space' },
    { id: 'r2', name: 'Disk full', pattern: 'ENOSPC' },
    { id: 'r3', name: 'OOM', pattern: 'killed process' }] });
  assert.equal(salvaged.data.alertRules.length, 2);
  assert.equal(core.validateUserData(salvaged.data).ok, true);
});

test('M1: corrupt backup never overwrites, restore never clobbers (static)', () => {
  const main = read('main.js');
  assert.match(main, /async function backupCorruptFile/);
  assert.match(main, /await fsp\.link\(file, dest\)/,
    'exclusive link, not rename-overwrite');
  assert.match(main, /crypto\.randomBytes\(6\)\.toString\('hex'\)/,
    'unique backup suffix');
  assert.match(main, /async function restoreBackupFile/);
  assert.doesNotMatch(main, /rename\([^)]*\.corrupt-/,
    'no rename onto a corrupt-backup name remains');
  assert.match(main, /if \(!backupPath\)/,
    'salvage is not written over the original when backup fails');
});

test('H2: every shipped text file exists for the complete dump', () => {
  for (const f of ['LICENSE', 'CONTRIBUTING.md', 'CONTRIBUTORS.md',
    '.gitignore', '.github/workflows/test.yml', 'docs/LESSONS.md',
    'docs/RUST_ASSESSMENT.md', 'tests/bench.mjs', 'tests/gui-smoke.mjs',
    'tests/simulate.mjs', 'tools/make_icon.py', 'tools/ui-overflow.js',
    'tools/ui-overflow-stub.js', 'rust/src/main.rs', 'rust/Cargo.toml',
    'rust/Cargo.lock', 'package-lock.json'])
    assert.ok(fs.existsSync(path.join(root, f)), f);
});
