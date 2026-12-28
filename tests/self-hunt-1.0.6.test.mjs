// LogForge 1.0.6 self-hunt regressions (A.R.J): every case below was
// probe-verified against the 1.0.5 source before fixing. Behavioral
// where possible; static guards only for Electron-main/renderer wiring
// that cannot be imported outside Electron (labelled as such).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const root = path.join(import.meta.dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const E = (over = {}) => ({ at: 1700000000000, priority: 3, unit: 'ssh.service',
  pid: 42, message: 'Failed password', ...over });

test('regex: nested quantified alternation and two wildcards refused, fast', () => {
  for (const bad of ['((a|aa))+b', '((a|aa))+$', '(?:(?:a|aa))+b', 'a.*a.*b',
    'a.*b.*c', '.*error.*', 'a[\\s\\S]*a[\\s\\S]*b', 'a.{0,}b.{0,}c',
    '[^x]*a[^x]*b', '(a?)+b', '((a|b))+c'])
    assert.equal(core.compileSafeRegex(bad).ok, false, bad);
  for (const ok of ['error.*timeout', 'failed|denied', '(?:ab)+cd',
    '(?<n>ab)+', '[(]+x', '\\d+\\.\\d+', '[a-z]+@[a-z]+'])
    assert.equal(core.compileSafeRegex(ok).ok, true, ok);
  // Accepted patterns stay fast on a maximum-length hostile line.
  const entries = [E({ message: 'error' + 'a'.repeat(3995) })];
  const t0 = Date.now();
  assert.equal(core.filterBySearchTimed(entries, 'error.*timeout', 'regex', 500).entries.length, 0);
  assert.ok(Date.now() - t0 < 1000);
});

test('timeline: long span widens buckets instead of fabricating a spike', () => {
  const base = 1700000000000, entries = [];
  for (let i = 0; i < 10; i++) entries.push(E({ at: base + i * 30 * 86400000 }));
  entries.push(E({ at: base + 400 * 86400000, message: 'late' }));
  const t = core.computeErrorTimeline(entries);
  assert.ok(t.bucketMs > 86400000, 'bucket widened beyond one day');
  assert.equal(t.buckets.reduce((a, b) => a + b.total, 0), 11);
  const last = t.buckets[t.buckets.length - 1];
  assert.ok(last.end > base + 400 * 86400000, 'last bucket covers the last entry');
  assert.ok(last.total <= 2, 'late entries are not lumped together');
});

test('user data: strict shapes, duplicate ids, salvage keeps valid items', () => {
  assert.equal(core.validateUserData({ presets: 'oops' }).ok, false);
  assert.equal(core.validateUserData({ bookmarks: [{ message: '' }] }).ok, false);
  assert.equal(core.validateUserData({ presets: [
    { id: 'same', name: 'A' }, { id: 'same', name: 'B' }] }).ok, false);
  assert.equal(core.validateUserData({ alertRules: [
    { id: 'same', name: 'A', pattern: 'x' },
    { id: 'same', name: 'B', pattern: 'y' }] }).ok, false);
  const salvaged = core.salvageUserData({
    presets: [{ name: 'keep' },
      { name: 'now-unsafe', search: 'a.*a.*b', searchMode: 'regex' }],
    alertRules: [{ name: 'keep', pattern: 'failed' }, { name: '', pattern: 'x' }],
    bookmarks: [E(), { message: '' }],
  });
  assert.equal(salvaged.data.presets.length, 1);
  assert.equal(salvaged.data.alertRules.length, 1);
  assert.equal(salvaged.data.bookmarks.length, 1);
  assert.equal(salvaged.dropped, 3);
});

test('bookmark key distinguishes messages differing after 200 chars', () => {
  const a = E({ message: 'x'.repeat(200) + 'AAA' });
  const b = E({ message: 'x'.repeat(200) + 'BBB' });
  assert.notEqual(core.bookmarkKey(a), core.bookmarkKey(b));
  assert.equal(core.bookmarkKey(a), core.bookmarkKey({ ...a }));
  const v = core.validateUserData({ bookmarks: [a, b] });
  assert.equal(v.data.bookmarks.length, 2);
});

test('csv guard, grep escape, name cap, surrogate-safe truncation', () => {
  assert.equal(core.csvCell(' =2+2'), "' =2+2");
  assert.equal(core.csvCell('|calc'), "'|calc");
  // Non-ASCII cased chars expand to case-variant alternation (fresh6 M1:
  // journalctl --case-sensitive=no folds ASCII only).
  assert.equal(core.escapeGrepLiteral('café'), 'caf(?:é|É)');
  assert.equal(core.escapeGrepLiteral('a.b:c/d'), 'a\\.b:c/d');
  assert.equal(core.validatePreset({ name: 'x'.repeat(80) }).preset.name.length, 60);
  const cut = core.sanitizeText('a'.repeat(3999) + '\u{1F600}bc');
  assert.ok(!/[\uD800-\uDBFF] …/.test(cut), 'no lone surrogate before truncation marker');
});

test('alert evaluation: empty/invalid pattern never fires, unevaluated split', () => {
  const state = () => ({ lastByRule: new Map(), recent: [] });
  assert.equal(core.evaluateAlertRules([E()],
    [{ id: 'r', name: 'R', pattern: '', mode: 'literal', cooldownSec: 0 }], state(), 1000)
    .alerts.length, 0);
  assert.equal(core.evaluateAlertRules([E()],
    [{ id: 'r', name: 'R', pattern: '((a|aa))+b', mode: 'regex', cooldownSec: 0 }], state(), 1000)
    .alerts.length, 0);
  const rule = core.validateAlertRule({ id: 'r', name: 'R', pattern: 'failed',
    cooldownSec: 0 }).rule;
  const many = Array.from({ length: 5000 }, () => E({ message: 'a'.repeat(4000) }));
  const r = core.evaluateAlertRules(many, [rule], state(), 1000, 1);
  assert.ok(r.unevaluated > 0, 'budget overflow counted as unevaluated');
});

test('rust helper: numeric fields and empty-unit fallback agree with JS', () => {
  const bin = path.join(root, 'bin', 'logforge-scan');
  if (!fs.existsSync(bin)) return;
  const text = '{"PRIORITY":3,"MESSAGE":"num","_SYSTEMD_UNIT":"",' +
    '"UNIT":"fallback.service","__REALTIME_TIMESTAMP":1700000000000000}';
  const r = spawnSync(bin, ['num', '0'], { input: text, encoding: 'utf8' });
  const rs = JSON.parse(r.stdout);
  const js = core.computeStats(core.parseJournalJson(text).entries, 'num');
  assert.equal(rs.errors, js.errors);
  assert.deepEqual(rs.topUnits, js.topUnits);
});

test('static (main): FIFO-safe open, salvage load, atomic single-flight export', () => {
  const main = read('main.js');
  assert.match(main, /O_NONBLOCK/);
  assert.match(main, /O_NOFOLLOW/);
  assert.match(main, /salvageUserData/);
  assert.match(main, /readBounded\(userDataPath\(\), 8 \* 1024 \* 1024\)/);
  assert.match(main, /exportBusy/);
  assert.match(main, /summaryLabel/);
  assert.match(main, /parsedRaw\.bad === 0/, 'stats fall back on unreadable lines');
  assert.match(main, /alerts\.length \|\| suppressed \|\| unevaluated/);
});

test('static (renderer): serialized saves, honest cancel/preset, mark cap', () => {
  const app = read('app.js');
  assert.match(app, /saveDataChain/);
  assert.match(app, /hasUnsafeQuantifiedGroup\(p\)/);
  assert.match(app, /countUnboundedWildcards\(p\) > 1/);
  assert.match(app, /ranges\.length < 50/); // highlight mark cap (range-based since 1.0.9)
  assert.match(app, /Cancelling query…/);
  assert.doesNotMatch(app, /\$\('queryStatus'\)\.textContent = 'Query cancelled\.'/);
  assert.match(app, /suppressAutoQuery/);
  assert.match(app, /was not applied/);
  assert.match(app, /followDroppedBase = state\.followDroppedMain/);
  assert.match(app, /state\.followSearch = q\.search/);
  assert.match(app, /built-in preset; choose another name/);
});
