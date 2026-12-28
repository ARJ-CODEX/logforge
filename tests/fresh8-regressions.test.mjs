// LogForge fresh8 regressions (A.R.J): Qwen fresh8 DO NOT SEND blocker
// B1 verified against source. The ambiguous-alternation cap counted
// groups, not branch multiplicity: six 6-branch groups
// (a|aa|aaa|aaaa|aaaaa|aaaaaa) repeated 6 times + b (169 chars) was
// accepted and took ~0.3s on one 4000-char line, so the 64-entry
// budget granularity blocked the main process for tens of seconds
// with Cancel dead. The product of overlapping-branch counts across
// ambiguous groups is now capped at 64 in core and the renderer
// mirror.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');

test('regex freeze: ambiguous branch multiplicity product refused', () => {
  const six = '(a|aa|aaa|aaaa|aaaaa|aaaaaa)';
  for (const p of [
    six.repeat(6) + 'b', // 6^6 combinations, the reported freeze
    six.repeat(3) + 'b', // 216
    '(a|aa|aaa)'.repeat(4) + 'b', // 81
    '(a|aa|aaa|aaaa)'.repeat(4) + 'b', // 256
    '(|a|aa|aaa|aaaa|aaaaa)'.repeat(3) + 'b', // empty branch counts
    '([a-z]|a|aa|aaa)'.repeat(4) + 'b', // class branch overlaps
    '((a|aa|aaa)(a|aa|aaa))'.repeat(2) + 'b', // nested groups multiply
    '(?:a|aa|aaa|aaaa|aaaaa|aaaaaa)'.repeat(6) + 'b',
  ]) assert.equal(core.compileSafeRegex(p).ok, false, p);
  // Bounded products and disjoint branches stay legal and fast.
  for (const p of [
    six.repeat(2) + 'b', // 36
    six + 'b', // single group, 6
    '(?:a|aa)'.repeat(6) + 'b', // 64, the previous boundary
    '(a|aa|aaa)'.repeat(3) + 'b', // 27
    '(foo|bar|baz|qux)'.repeat(4) + 'b', // only bar/baz overlap: 2^4
    '(a|b|c|d|e|f|g|h)'.repeat(6) + 'b', // fully disjoint
    '(GET|POST) (200|404)',
    '(error|warning|failed)',
  ]) {
    const c = core.compileSafeRegex(p);
    assert.equal(c.ok, true, p);
    const t = Date.now();
    c.regex.test('a'.repeat(4000));
    assert.ok(Date.now() - t < 1000, p + ' must not freeze');
  }
});

test('regex freeze: class/escape overlap detection is sound, not sampled', () => {
  // Fresh9 DO NOT SEND B1: (\w|[b]) and ([ab]|[bc]) overlap only on
  // 'b', which the old fixed sample set never tested, so the groups
  // were classified disjoint and 22 repetitions froze one line.
  for (const p of [
    '(\\w|[b])'.repeat(22) + 'f',
    '([ab]|[bc])'.repeat(18) + 'f',
    '(\\w|\\d)'.repeat(7) + 'f',
    '([^a]|[^b])'.repeat(7) + 'f',
    '([\\w]|[b])'.repeat(7) + 'f',
    '(\\s|[\\t])'.repeat(7) + 'f',
    '([\\x00-\\x7f]|b)'.repeat(7) + 'f',
  ]) assert.equal(core.compileSafeRegex(p).ok, false, p);
  // Provably disjoint class/escape pairs stay legal.
  for (const p of [
    '(\\d|[a-f])'.repeat(6) + 'f',
    '([0-9]|[a-f])'.repeat(6) + 'f',
    '(\\d|\\s)'.repeat(6) + 'f',
    '([^a]|a)'.repeat(6) + 'f',
    '(\\w|[b])'.repeat(6) + 'f',
  ]) {
    const c = core.compileSafeRegex(p);
    assert.equal(c.ok, true, p);
    const t = Date.now();
    c.regex.test('b'.repeat(4000));
    assert.ok(Date.now() - t < 1000, p + ' must not freeze');
  }
});
