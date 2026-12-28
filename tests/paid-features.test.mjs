// LogForge paid-feature upgrade tests (A.R.J): saved presets, follow alert
// rules with rate limiting, safe regex search, CSV + incident summary,
// bookmarks, error-spike timeline. Standards: ISTQB boundary/equivalence,
// OWASP-style hostile input, property-style round trips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const root = path.join(import.meta.dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const E = (over = {}) => ({ at: 1700000000000, priority: 3, unit: 'ssh.service',
  pid: 42, message: 'Failed password for user', ...over });

test('safe regex: accepts useful patterns, rejects catastrophic/hostile', () => {
  for (const ok of ['failed|denied', 'error.*timeout', '\\d+\\.\\d+', '[a-z]+@[a-z]+',
    'invalid user \\w+', '^kernel:', 'a*b', '(ab)+cd(ef)+', '(?:ab)+cd'])
    assert.equal(core.compileSafeRegex(ok).ok, true, ok);
  for (const bad of ['(a+)+$', '(a*)*', '(x+x+)+y', '(a|aa)+$', '(a|a)*$',
    'a*a*a*b', 'a+?a+', '\\s+\\S+', 'x{0,100}y{0,100}', '(a)\\1', 'foo(?=bar)',
    'foo(?<!bar)', '.*.*.*x', 'a'.repeat(201), '', '[unclosed', 'a**b'.replace('**', '* *'),
    '((a|aa))+b', 'a.*a.*b', '.*error.*', 'foo.*bar.*baz', 'a[\\s\\S]*b[\\s\\S]*c'])
    assert.equal(core.compileSafeRegex(bad).ok, false, JSON.stringify(bad));
});

test('safe regex: evil input text completes fast with accepted patterns', () => {
  const entries = Array.from({ length: 500 }, () =>
    E({ message: 'a'.repeat(4000) }));
  const t0 = Date.now();
  const scan = core.filterBySearchTimed(entries, 'a*b', 'regex', 300);
  assert.equal(scan.entries.length, 0);
  assert.equal(scan.timedOut, true, 'time budget stops pathological scans');
  assert.ok(scan.scanned < entries.length);
  assert.ok(Date.now() - t0 < 3000, 'bounded regex filtering');
  const fast = core.filterBySearchTimed([E(), E({ message: 'ok' })], 'failed', 'regex');
  assert.equal(fast.timedOut, false);
  assert.equal(fast.entries.length, 1);
});

test('regex query: validated, never sent to journalctl, filters locally', () => {
  const v = core.validateQuery({ search: 'failed|denied', searchMode: 'regex' });
  assert.equal(v.ok, true);
  assert.equal(v.query.searchMode, 'regex');
  const args = core.buildJournalArgs(v.query);
  assert.ok(!args.includes('-g'), 'raw regex must not reach journalctl');
  assert.ok(!core.buildJournalArgs(v.query, true).includes('-g'));
  assert.equal(core.validateQuery({ search: '(a+)+', searchMode: 'regex' }).ok, false);
  const lit = core.validateQuery({ search: 'a.b', searchMode: 'literal' });
  assert.ok(core.buildJournalArgs(lit.query).includes('-g'));
  const entries = [E(), E({ message: 'Accepted password' }), E({ message: 'DENIED by policy' })];
  assert.equal(core.filterBySearch(entries, 'failed|denied', 'regex').length, 2);
  assert.equal(core.filterBySearch(entries, 'FAILED', 'literal').length, 1);
  assert.deepEqual(core.findMatchRanges('error and error', 'error', 'literal'),
    [[0, 5], [10, 15]]);
  assert.deepEqual(core.findMatchRanges('a1 b22', '\\d+', 'regex'), [[1, 2], [4, 6]]);
  assert.deepEqual(core.findMatchRanges('aaa', 'x*', 'regex').length <= 50, true);
  assert.deepEqual(core.findMatchRanges('aaa', '(a+)+', 'regex'), []);
});

test('presets: validation, duplicate names, caps, custom range', () => {
  const good = { presets: [{ id: 'p1', name: 'SSH errors', scope: 'system', priorityMax: 3,
    unit: 'ssh.service', range: 'hour', lines: 500, search: 'failed', searchMode: 'literal' }] };
  const v = core.validateUserData(good);
  assert.equal(v.ok, true);
  assert.equal(v.data.presets[0].name, 'SSH errors');
  assert.equal(core.validateUserData({ presets: [
    { name: 'X' }, { name: 'x' }] }).ok, false, 'duplicate names rejected');
  assert.equal(core.validateUserData({ presets: [{ name: '' }] }).ok, false);
  assert.equal(core.validateUserData({ presets: [{ name: 'bad', unit: 'a;rm' }] }).ok, false);
  assert.equal(core.validateUserData({ presets: [{ name: 'bad', search: '(a+)+',
    searchMode: 'regex' }] }).ok, false);
  assert.equal(core.validateUserData({ presets: Array.from({ length: 51 },
    (_, i) => ({ name: 'p' + i })) }).ok, false, 'preset cap');
  assert.equal(core.validateUserData({ presets: [{ name: 'c', range: 'custom',
    since: 2000, until: 1000 }] }).ok, false);
  const custom = core.validateUserData({ presets: [{ name: 'c', range: 'custom',
    since: 1000, until: 2000 }] });
  assert.equal(custom.ok, true);
  assert.equal(custom.data.presets[0].since, 1000);
  // Hostile shapes never crash and never pass through unsanitized.
  for (const junk of [null, 42, 'x', [], { presets: 'x' }, { presets: [null, 7] }]) {
    const r = core.validateUserData(junk);
    assert.equal(typeof r.ok, 'boolean');
  }
  const hostile = core.validateUserData({ presets: [{ name: '\x1b[31mEvil\x07',
    id: '../../etc' }] });
  assert.equal(hostile.ok, true);
  assert.ok(!hostile.data.presets[0].name.includes('\x1b'));
  assert.ok(!hostile.data.presets[0].id.includes('/'));
});

test('alert rules: validation plus cooldown and global rate limit', () => {
  assert.equal(core.validateAlertRule({ name: 'x', pattern: '(a+)+', mode: 'regex' }).ok, false);
  assert.equal(core.validateAlertRule({ name: '', pattern: 'x' }).ok, false);
  assert.equal(core.validateAlertRule({ name: 'x', pattern: '' }).ok, false);
  assert.equal(core.validateAlertRule({ name: 'x', pattern: 'y', priorityMax: 99 }).ok, false);
  const rule = core.validateAlertRule({ id: 'r1', name: 'SSH', pattern: 'failed',
    priorityMax: 3, unit: 'ssh', cooldownSec: 60 }).rule;
  const state = { lastByRule: new Map(), recent: [] };
  const now = 1700000000000;
  let r = core.evaluateAlertRules([E(), E(), E()], [rule], state, now);
  assert.equal(r.alerts.length, 1, 'cooldown collapses repeats');
  assert.equal(r.suppressed, 2);
  r = core.evaluateAlertRules([E()], [rule], state, now + 30000);
  assert.equal(r.alerts.length, 0);
  assert.equal(r.suppressed, 1);
  r = core.evaluateAlertRules([E()], [rule], state, now + 61000);
  assert.equal(r.alerts.length, 1, 'fires again after cooldown');
  // Priority and unit gates.
  const s2 = { lastByRule: new Map(), recent: [] };
  assert.equal(core.evaluateAlertRules([E({ priority: 6 })], [rule], s2, now).alerts.length, 0);
  assert.equal(core.evaluateAlertRules([E({ unit: 'cron.service' })], [rule], s2, now).alerts.length, 0);
  assert.equal(core.evaluateAlertRules([E()], [{ ...rule, enabled: false }], s2, now).alerts.length, 0);
  // Global cap: 10 distinct no-cooldown rules, at most 5 alerts per minute.
  const rules = Array.from({ length: 10 }, (_, i) =>
    core.validateAlertRule({ id: 'g' + i, name: 'G' + i, pattern: 'failed', cooldownSec: 0 }).rule);
  const s3 = { lastByRule: new Map(), recent: [] };
  r = core.evaluateAlertRules([E()], rules, s3, now);
  assert.equal(r.alerts.length, core.ALERT_GLOBAL_PER_MIN);
  assert.equal(r.suppressed, 5);
  r = core.evaluateAlertRules([E()], rules, s3, now + 61000);
  assert.equal(r.alerts.length, core.ALERT_GLOBAL_PER_MIN, 'window slides');
  // Regex rule.
  const rx = core.validateAlertRule({ id: 'rx', name: 'RX', pattern: 'failed|denied',
    mode: 'regex', cooldownSec: 0 }).rule;
  assert.equal(core.evaluateAlertRules([E({ message: 'denied' })], [rx],
    { lastByRule: new Map(), recent: [] }, now).alerts.length, 1);
});

test('CSV export: RFC4180 quoting and formula-injection guard', () => {
  const csv = core.exportCsv([
    E({ message: 'plain' }),
    E({ message: 'with, comma and "quote"\nand newline', unit: '=cmd' }),
    E({ at: null, priority: 6, unit: '', pid: null, message: '+formula' }),
    E({ message: '@mention' }), E({ message: '-dash' }),
  ]);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'timestamp_iso,priority,priority_name,unit,pid,message');
  assert.ok(csv.endsWith('\r\n'));
  assert.ok(csv.includes('"with, comma and ""quote""\nand newline"'));
  assert.ok(csv.includes("'=cmd"), 'unit formula guarded');
  assert.ok(csv.includes("'+formula") && csv.includes("'@mention") && csv.includes("'-dash"));
  assert.equal(core.csvCell('a"b'), '"a""b"');
  assert.equal(core.csvCell('safe'), 'safe');
});

test('incident summary: totals, repeats, spikes, first/last error', () => {
  const base = 1700000000000;
  const entries = [];
  for (let i = 0; i < 20; i++)
    entries.push(E({ at: base + i * 1000, message: `connection ${1000 + i} refused` }));
  for (let i = 0; i < 20; i++)
    entries.push(E({ at: base + 3600000 + i * 60000, priority: 6, unit: 'cron.service', message: 'ok' }));
  const md = core.buildIncidentSummary(entries, { generatedAt: base, label: 'test' });
  assert.match(md, /# LogForge incident summary/);
  assert.match(md, /Entries: 40 \(20 errors/);
  assert.match(md, /20× connection # refused/);
  assert.match(md, /ssh\.service: 20/);
  assert.match(md, /First: .*connection 1000 refused/);
  assert.match(md, /Last: .*connection 1019 refused/);
  assert.match(md, /errors in one bucket|No error spike/);
  const empty = core.buildIncidentSummary([], { generatedAt: base });
  assert.match(empty, /Entries: 0/);
  assert.match(empty, /No errors/);
});

test('error-spike timeline: buckets, threshold, no-timestamp honesty', () => {
  const base = 1700000000000;
  const entries = [];
  for (let i = 0; i < 30; i++) entries.push(E({ at: base + i * 100 }));
  for (let h = 1; h <= 10; h++) entries.push(E({ at: base + h * 3600000, priority: 6 }));
  const t = core.computeErrorTimeline(entries);
  assert.ok(t.buckets.length >= 2 && t.buckets.length <= 49);
  assert.equal(t.buckets.reduce((a, b) => a + b.total, 0), 40);
  assert.equal(t.buckets.reduce((a, b) => a + b.errors, 0), 30);
  assert.ok(t.spikes.length >= 1, 'burst detected as spike');
  assert.ok(t.spikes[0].errors >= t.threshold);
  const flat = core.computeErrorTimeline(
    Array.from({ length: 24 }, (_, i) => E({ at: base + i * 3600000, priority: 6 })));
  assert.equal(flat.spikes.length, 0);
  assert.deepEqual(core.computeErrorTimeline([E({ at: null })]).buckets, []);
  assert.deepEqual(core.computeErrorTimeline([]).spikes, []);
});

test('bookmarks: dedupe, caps, sanitization, key stability', () => {
  const v = core.validateUserData({ bookmarks: [E(), E(), E({ message: 'other' })] });
  assert.equal(v.ok, true);
  assert.equal(v.data.bookmarks.length, 2, 'exact duplicates deduped');
  assert.equal(v.data.bookmarks[0].key, core.bookmarkKey(E()));
  assert.equal(core.validateUserData({ bookmarks: Array.from({ length: 201 },
    (_, i) => E({ message: 'm' + i })) }).ok, false, 'bookmark cap');
  const hostile = core.validateUserData({ bookmarks: [
    E({ message: '\x1b[31mred\x07', unit: 'x'.repeat(500) })] });
  assert.ok(!hostile.data.bookmarks[0].message.includes('\x1b'));
  assert.ok(hostile.data.bookmarks[0].unit.length <= 128 + 20);
  assert.equal(core.validateUserData({ notifyAlerts: false }).data.notifyAlerts, false);
  assert.deepEqual(core.emptyUserData(),
    { presets: [], alertRules: [], bookmarks: [], notifyAlerts: true });
});

test('wiring: IPC, notification, export kinds, UI ids, rollback save', () => {
  const main = read('main.js'), app = read('app.js'), html = read('index.html'),
    preload = read('preload.js');
  for (const ch of ['lf:data-get', 'lf:data-set', 'lf:follow-alerts'])
    assert.ok(main.includes(ch) && preload.includes(ch), ch);
  assert.match(main, /Notification\.isSupported\(\)/);
  assert.match(main, /evaluateAlertRules\(/);
  assert.match(main, /'csv', 'summary'/);
  assert.match(main, /user-data\.json/);
  assert.match(main, /flag: 'wx'/);
  for (const id of ['presetSelect', 'presetApply', 'presetSave', 'presetDelete',
    'qSearchMode', 'fSearchMode', 'exportCsv', 'exportSummary', 'bookmarkList',
    'alertAdd', 'alertRuleList', 'alertHistory', 'alertNotify', 'statsTimeline', 'spikeList'])
    assert.ok(html.includes(`id="${id}"`), id + ' in html');
  assert.match(app, /state\.data = prev/, 'failed save rolls back');
  assert.match(app, /BUILTIN_PRESETS/);
  assert.ok(!app.includes('innerHTML'));
  assert.ok(!/By A\.R\.J/.test(html + app + main), 'no former credit text in app code');
});
