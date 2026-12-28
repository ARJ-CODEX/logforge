// LogForge fresh7 regressions (A.R.J): Qwen fresh7 DO NOT SEND findings
// verified against source. (1) Regex freeze: repeated ambiguous
// alternation groups ((?:a|aa) x20 + b took 12s on one 4000-char line,
// (a+|aa)(a+|aa)b froze outright) and a quantifier separated only by
// an alternation branch ((a+|aa)a+b, >10s) were accepted. (2) Whole
// file: readBounded stat-then-readFile loaded a file that grew
// mid-read whole; parseJournalJson/parsePlainLog split the whole text
// into line strings. (3) Rust caps: the statistics helper read stdin
// whole with no input, line-length, or parsed-value cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const root = path.join(import.meta.dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('regex freeze: repeated ambiguous alternation groups refused', () => {
  for (const p of [
    '(?:a|aa)'.repeat(20) + 'b',
    '(?:a|aa)'.repeat(7) + 'b',
    '(|a)'.repeat(20) + 'b',
    '([a-z]|a)'.repeat(20) + 'b',
    '((a)|(aa))'.repeat(10) + 'b',
    '(a+|aa)(a+|aa)b',
    '(a|aa)'.repeat(5) + '(a+|aa)b',
  ]) assert.equal(core.compileSafeRegex(p).ok, false, p);
  // Bounded repetitions and disjoint alternation stay legal and fast.
  for (const p of [
    '(?:a|aa)'.repeat(6) + 'b',
    '(a+|aa)b',
    '(GET|POST) (200|404)',
    '(error|warning|failed)',
    '(\\d+)\\.(\\d+)',
    'error.*timeout',
    'a+(b|c)d+',
  ]) {
    const c = core.compileSafeRegex(p);
    assert.equal(c.ok, true, p);
    const t = Date.now();
    c.regex.test('a'.repeat(4000));
    assert.ok(Date.now() - t < 1000, p + ' must not freeze');
  }
});

test('regex freeze: quantifier behind an alternation branch refused', () => {
  for (const p of ['(a+|aa)a+b', '(a+|b+)a+b', '((a+|aa))a+b'])
    assert.equal(core.compileSafeRegex(p).ok, false, p);
  // Quantifiers in different branches of one group are not sequential.
  assert.equal(core.compileSafeRegex('(a+|a+)b').ok, true);
  // Separator after a group close still separates.
  assert.equal(core.compileSafeRegex('(\\d+)\\.(\\d+)').ok, true);
});

test('renderer highlight checker is in sync with core', () => {
  const seg = (s, a, b) => s.slice(s.indexOf(a), s.indexOf(b));
  assert.equal(
    seg(read('app.js'), 'function hasAdjacentQuantifiers', 'function safeHighlightRegex'),
    seg(read('core.js'), 'function hasAdjacentQuantifiers', 'function compileSafeRegex'));
  assert.match(read('app.js'), /countAmbiguousAlternations\(p\)/);
});

test('whole file: bounded read enforces cap during the read', () => {
  const main = read('main.js');
  const fn = main.slice(main.indexOf('async function readBounded'),
    main.indexOf('async function loadSettings'));
  assert.match(fn, /Buffer\.alloc\(maxBytes \+ 1\)/);
  assert.match(fn, /filled > maxBytes/);
  assert.doesNotMatch(fn, /fsp\.readFile/);
  assert.match(main, /err = \(err \+ errDec\.write\(d\)\)\.slice\(0, 100000\)/);
});

test('whole file: parsers keep semantics without splitting whole text', () => {
  const coreSrc = read('core.js');
  const pj = coreSrc.slice(coreSrc.indexOf('function parseJournalJson'),
    coreSrc.indexOf('function parseBoots'));
  assert.doesNotMatch(pj, /\.split\(/);
  const r = core.parseJournalJson(
    '{"MESSAGE":"a"}\nbad\n{"MESSAGE":"b"}\n', 5000);
  assert.deepEqual(r.entries.map(e => e.message), ['a', 'b']);
  assert.equal(r.bad, 1);
  assert.deepEqual(
    core.parsePlainLog('l1\nl2\nl3\n', 2).map(e => e.message), ['l3']);
  assert.deepEqual(
    core.parsePlainLog('l1\nl2\nl3', 2).map(e => e.message), ['l2', 'l3']);
  assert.deepEqual(core.parsePlainLog('only', 5).map(e => e.message), ['only']);
  assert.deepEqual(core.parsePlainLog('', 5), []);
});

test('rust caps: helper refuses oversized input/line/values, JS fallback shape', () => {
  const bin = path.join(root, 'bin', 'logforge-scan');
  assert.ok(fs.existsSync(bin), 'scanner binary present');
  const run = input => spawnSync(bin, [], { input, maxBuffer: 64 * 1024 * 1024 });
  const ok = run('{"MESSAGE":"hello error","PRIORITY":"3"}\n');
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).total, 1);
  // Single line over 1 MiB: refused (nonzero), not skipped or loaded.
  const giant = run('{"MESSAGE":"' + 'x'.repeat(2_000_000) + '"}\n');
  assert.notEqual(giant.status, 0);
  // Parsed-value budget exceeded inside one line.
  const nested = run('[' + '1,'.repeat(150_000) + '1]\n');
  assert.notEqual(nested.status, 0);
  // Source-level caps are present for input as well.
  const rs = read('rust/src/main.rs');
  assert.match(rs, /MAX_INPUT: u64 = 32 \* 1024 \* 1024/);
  assert.match(rs, /\.take\(MAX_INPUT \+ 1\)/);
  assert.match(rs, /MAX_LINE: usize = 1024 \* 1024/);
  assert.match(rs, /budget: 100_000/);
  // execFileSync sanity: normal journal line still counted.
  const out = execFileSync(bin, ['error', '0'],
    { input: '{"MESSAGE":"an error","_SYSTEMD_UNIT":"x.service"}\n' });
  assert.equal(JSON.parse(out).matches, 1);
});
