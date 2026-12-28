// LogForge unit + hostile-input tests (A.R.J). Run: node --test tests/logforge.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');

test('sanitize strips ANSI, OSC, controls, bidi; caps length', () => {
  assert.equal(core.sanitizeText('\x1b[31mred\x1b[0m plain'), 'red plain');
  assert.equal(core.sanitizeText('\x1b]8;;http://evil\x07link\x1b]8;;\x07'), 'link');
  assert.equal(core.sanitizeText('a\x00b\x07c\x1fd'), 'abcd');
  assert.equal(core.sanitizeText('x\u202ey\u2066z'), 'xyz');
  assert.equal(core.sanitizeText('keep\ttab\nline'), 'keep\ttab\nline');
  const huge = core.sanitizeText('A'.repeat(100000));
  assert.ok(huge.length < 4100 && huge.endsWith('[truncated]'));
  assert.equal(core.sanitizeText([104, 105, 0, 33]), 'hi!');
  assert.equal(core.sanitizeText(null), '');
  assert.equal(core.sanitizeText(undefined), '');
});

test('grep escaping makes search literal', () => {
  assert.equal(core.escapeGrepLiteral('a.b*c'), 'a\\.b\\*c');
  assert.equal(core.escapeGrepLiteral('plain text'), 'plain text');
  assert.ok(!core.escapeGrepLiteral('$(reboot); rm -rf /').includes('$('));
});

test('validateQuery accepts good, rejects hostile', () => {
  const ok = core.validateQuery({ scope: 'system', priorityMax: 3, unit: 'ssh.service',
    range: 'hour', lines: 500, search: 'failed password' });
  assert.equal(ok.ok, true);
  for (const bad of [
    { unit: 'ssh.service; reboot' }, { unit: '$(id)' }, { unit: '../etc/passwd' },
    { unit: '-u' }, { unit: 'a'.repeat(300) }, { priorityMax: 99 }, { priorityMax: -1 },
    { priorityMax: 'x' }, { range: 'custom', since: 2000, until: 1000 },
    { range: 'custom', since: 1, until: 1 + 400 * 86400000 },
    { range: 'custom', since: Date.now() + 30 * 86400000, until: Date.now() + 31 * 86400000 },
    { boot: 'not-a-boot' }, { boot: '-9999' }, { search: 'x'.repeat(5000) },
  ]) {
    // oversized search is capped by sanitize; only assert rejection where designed
    const r = core.validateQuery(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
  assert.equal(core.validateQuery(null).ok, true); // defaults
  assert.equal(core.validateQuery({ lines: 999999 }).query.lines, 1000); // bounded
  assert.equal(core.validateQuery({ scope: 'root' }).query.scope, 'all');
});

test('buildJournalArgs: fixed shape, no shell metacharacters unescaped', () => {
  const { query } = core.validateQuery({ scope: 'user', priorityMax: 4, unit: 'a@b.service',
    range: 'boot', lines: 200, search: 'x|y;z' });
  const args = core.buildJournalArgs(query);
  assert.deepEqual(args.slice(0, 4), ['--no-pager', '-o', 'json', '--lines']);
  assert.ok(args.includes('--user') && args.includes('0..4') && args.includes('-b'));
  const g = args[args.indexOf('-g') + 1];
  assert.equal(g, 'x\\|y;z'); // ; is literal in PCRE, only metachars escape
  const follow = core.buildJournalArgs(query, true);
  assert.ok(follow.includes('-f') && follow.includes('-n'));
  assert.ok(!follow.includes('--since'));
  const { query: kq } = core.validateQuery({ kernel: true, range: 'today' });
  assert.ok(core.buildJournalArgs(kq).includes('-k'));
});

test('parseJournalJson handles real shape, byte messages, garbage', () => {
  const text = [
    JSON.stringify({ __REALTIME_TIMESTAMP: '1797440862069257', PRIORITY: '3',
      _SYSTEMD_UNIT: 'ssh.service', _PID: '42', MESSAGE: 'Failed \x1b[31mbadly\x1b[0m' }),
    JSON.stringify({ PRIORITY: '99', MESSAGE: [104, 105] }),
    'not json at all', '', '{"broken"',
    JSON.stringify({ PRIORITY: '6', SYSLOG_IDENTIFIER: 'kernel', MESSAGE: 'ok' }),
  ].join('\n');
  const { entries, bad } = core.parseJournalJson(text);
  assert.equal(entries.length, 3);
  assert.equal(bad, 2);
  assert.equal(entries[0].priorityName, 'err');
  assert.equal(entries[0].message, 'Failed badly');
  assert.equal(entries[0].pid, 42);
  assert.equal(entries[1].priority, 6); // out-of-range priority normalized
  assert.equal(entries[1].message, 'hi');
  assert.equal(entries[2].unit, 'kernel');
  assert.equal(core.parseJournalJson('x\n'.repeat(10), 3).entries.length, 0);
});

test('parseBoots / parseFailedUnits / parseUnitNames', () => {
  const boots = core.parseBoots(
    'IDX BOOT ID FIRST ENTRY LAST ENTRY\n 0 62f8c01dda5244d784c4c7c11fecae3c Wed 2026-12-16 16:35:06 UTC  Wed 2026-12-16 17:07:42 UTC\n-1 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa Mon 2026-12-15 10:00:00 UTC  Mon 2026-12-15 11:00:00 UTC');
  assert.equal(boots.length, 2);
  assert.equal(boots[0].index, 0);
  const failed = core.parseFailedUnits(
    '● ssh.service loaded failed failed OpenSSH server\nbad line\ncron.service loaded failed failed Scheduler');
  assert.equal(failed.length, 2);
  assert.equal(failed[0].unit, 'ssh.service');
  assert.deepEqual(core.parseUnitNames('ssh.service loaded active\nnope\ncron.timer x'),
    ['cron.timer', 'ssh.service']);
});

test('log file allowlist rejects traversal and strangers', () => {
  assert.equal(core.validateLogFileName('syslog').ok, true);
  for (const bad of ['../etc/passwd', '/etc/passwd', 'shadow', 'syslog/../../etc/shadow',
    '', null, 42, 'syslog\x00', 'auth.log;id']) {
    assert.equal(core.validateLogFileName(bad).ok, false, String(bad));
  }
});

test('plain log parsing, priority guessing, filtering', () => {
  const entries = core.parsePlainLog('INFO start\nERROR boom\nwarning: low disk\n' + 'x'.repeat(9000));
  assert.equal(entries.length, 4);
  assert.equal(entries[1].priority, 3);
  assert.equal(entries[2].priority, 4);
  assert.ok(entries[3].message.length < 4100);
  assert.equal(core.filterEntries(entries, { search: 'BOOM' }).length, 1);
  assert.equal(core.filterEntries(entries, { priorityMax: 3 }).length, 1);
});

test('statistics are exact', () => {
  const mk = (priority, unit, hour, message) => ({
    priority, unit, message, at: new Date(2026, 0, 1, hour).getTime(), pid: null });
  const entries = [mk(3, 'a.service', 5, 'Error here'), mk(3, 'a.service', 5, 'error again'),
    mk(6, 'b.service', 6, 'fine'), mk(4, 'a.service', 5, 'warn')];
  const s = core.computeStats(entries, 'error');
  assert.equal(s.total, 4); assert.equal(s.errors, 2); assert.equal(s.matches, 2);
  assert.equal(s.byPriority[3], 2); assert.equal(s.byHour[5], 3);
  assert.deepEqual(s.topUnits[0], { unit: 'a.service', count: 3 });
});

test('follow buffer is bounded and counts drops', () => {
  const buf = [];
  assert.equal(core.pushBounded(buf, [1, 2, 3], 5), 0);
  assert.equal(core.pushBounded(buf, [4, 5, 6, 7], 5), 2);
  assert.deepEqual(buf, [3, 4, 5, 6, 7]);
  const big = [];
  core.pushBounded(big, Array.from({ length: 50000 }, (_, i) => i));
  assert.equal(big.length, core.FOLLOW_CAP);
  assert.equal(big[0], 45000);
});

test('export validation sanitizes hostile entries', () => {
  const out = core.validateExportEntries([
    { at: 'x', priority: 99, unit: '\x1b[31mevil', pid: -1, message: 'a\x07b' },
    null, 'junk', { message: 'ok', priority: 3 }]);
  assert.equal(out.length, 2);
  assert.equal(out[0].priority, 6);
  assert.equal(out[0].unit, 'evil');
  assert.equal(out[0].message, 'ab');
  assert.ok(core.exportText(out).includes('err -: ok'));
  assert.equal(core.validateExportEntries('nope').length, 0);
});

test('settings validation bounds everything', () => {
  assert.deepEqual(core.validateSettings(null),
    { fontSize: 14, wrap: true, lines: 1000, scope: 'all', reducedMotion: false, autoscroll: true });
  const s = core.validateSettings({ fontSize: 99, lines: 7, scope: 'root', wrap: false });
  assert.equal(s.fontSize, 14); assert.equal(s.lines, 1000); assert.equal(s.scope, 'all');
  assert.equal(s.wrap, false);
});

test('static safety: CSP offline, sandbox, no innerHTML with data, no shell', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.ok(html.includes("connect-src 'none'"));
  assert.ok(main.includes('contextIsolation: true'));
  assert.ok(main.includes('sandbox: true'));
  assert.ok(main.includes('nodeIntegration: false'));
  assert.ok(!/shell:\s*true/.test(main));
  assert.ok(!main.includes('exec(') || main.includes('execFile'));
  assert.ok(!app.includes('innerHTML'), 'renderer must not use innerHTML');
  assert.ok(!/https?:\/\/(?!github\.com\/ARJ-CODEX|arj-apps\.pages\.dev|arj-donate\.pages\.dev)/.test(html + app));
});

/* ---- GameBoost-pattern audit regressions (2026-12-17) ---- */
test('CSP: stat bars via CSSOM, no inline style attributes', () => {
  const rootDir = new URL('..', import.meta.url).pathname;
  for (const f of ['app.js', 'index.html', 'guide.js']) {
    const src = fs.readFileSync(rootDir + f, 'utf8');
    assert.ok(!src.includes('style="'), f + ' must not emit inline style attributes');
  }
  const html = fs.readFileSync(rootDir + 'index.html', 'utf8');
  assert.match(html, /style-src 'self'/);
  assert.ok(!html.includes('unsafe-inline'));
  assert.match(fs.readFileSync(rootDir + 'app.js', 'utf8'), /fill\.style\.width/);
});
test('spawn: detached groups, group kill, no unref escalation', () => {
  const rootDir = new URL('..', import.meta.url).pathname;
  const main = fs.readFileSync(rootDir + 'main.js', 'utf8');
  assert.ok((main.match(/detached: true/g) || []).length >= 2);
  assert.match(main, /killChildTree/);
  assert.match(main, /watchChildExit\(child/);
  assert.ok(!main.includes('.unref('));
});
test('path guard: log allowlist rejects traversal; realpath recheck present', () => {
  assert.equal(core.validateLogFileName('../etc/passwd').ok, false);
  assert.equal(core.validateLogFileName('/etc/passwd').ok, false);
  assert.equal(core.validateLogFileName('syslog/../../etc/passwd').ok, false);
  const rootDir = new URL('..', import.meta.url).pathname;
  const main = fs.readFileSync(rootDir + 'main.js', 'utf8');
  assert.match(main, /fsp\.realpath\(p\)/);
  assert.match(main, /path\.dirname\(real\) !== '\/var\/log'/);
});
