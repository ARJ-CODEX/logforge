// LogForge self bug-hunt regressions (A.R.J, 2026-12-24). Behavioral where
// possible; static guards only for Electron-main code that cannot be imported
// outside Electron (labelled as such).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const core = createRequire(import.meta.url)('../core.js');

test('export/parse: out-of-range timestamps never crash export', () => {
  const out = core.validateExportEntries([{ at: 1e20, priority: 3, message: 'x' }]);
  assert.equal(out[0].at, null);
  assert.match(core.exportText(out), /err -: x/);
  assert.equal(core.parseEntry({ __REALTIME_TIMESTAMP: '99999999999999999999', MESSAGE: 'x' }).at, null);
  assert.match(core.formatEntryLine({ at: 1e20, priority: 6, unit: '', pid: null, message: 'y' }), /info/);
});

test('validateQuery: strict boot id, single-line search, honest length cap', () => {
  assert.equal(core.validateQuery({ boot: '0x0' }).ok, false);
  assert.equal(core.validateQuery({ boot: '-1 ' }).ok, true);
  assert.equal(core.validateQuery({ boot: true }).ok, false);
  const q = core.validateQuery({ search: 'a\nb\tc' });
  assert.equal(q.ok, true);
  assert.equal(q.query.search, 'a b c');
  assert.ok(!core.buildJournalArgs(q.query).some(a => /[\r\n]/.test(a)));
  assert.equal(core.validateQuery({ search: 'x'.repeat(200) }).ok, true);
  assert.equal(core.validateQuery({ search: 'x'.repeat(201) }).ok, false);
});

test('rust helper agrees with JS on garbage lines, byte messages, surrogates', () => {
  const bin = path.join(root, 'bin', 'logforge-scan');
  if (!fs.existsSync(bin)) return; // JS fallback covers a missing helper
  const text = [
    JSON.stringify({ MESSAGE: [104, 105], PRIORITY: '3', _SYSTEMD_UNIT: 'a.service', __REALTIME_TIMESTAMP: '1700000000000000' }),
    'garbage line',
    '{"MESSAGE":"hi \\ud83d\\ude00","PRIORITY":"6"}',
    JSON.stringify({ MESSAGE: 'x'.repeat(5000) + ' needle', PRIORITY: '6' }),
  ].join('\n');
  for (const search of ['hi', '\u{1F600}', 'needle']) {
    const { entries } = core.parseJournalJson(text);
    const js = core.computeStats(entries, search);
    const rust = spawnSync(bin, [search, '0'], { input: text, encoding: 'utf8' });
    assert.equal(rust.status, 0);
    const rs = JSON.parse(rust.stdout);
    assert.equal(rs.total, js.total, `total for ${search}`);
    assert.equal(rs.matches, js.matches, `matches for ${search}`);
    assert.deepEqual(rs.byPriority, js.byPriority);
    assert.deepEqual(rs.topUnits, js.topUnits);
  }
});

test('static (main): UTF-8 chunk decoding, truncation honesty, group kill on non-close settle', () => {
  const main = read('main.js');
  assert.match(main, /new StringDecoder\('utf8'\)/);
  assert.match(main, /outDec\.write\(d\)/);
  assert.match(main, /followDec\.write\(d\)/);
  assert.match(main, /truncated = true/);
  assert.match(main, /if \(killGroup\) killChildTree\(child, 'SIGKILL'\)/);
});

test('static (main): settings save serializes and rolls back on failure', () => {
  const main = read('main.js');
  assert.match(main, /settingsSaveChain/);
  assert.match(main, /\.corrupt-/, 'corrupt settings are backed up, not silently overwritten');
  const renameAt = main.indexOf('await fsp.rename(tmp, settingsPath())');
  const assignAt = main.indexOf('settings = validated;');
  assert.ok(renameAt > 0 && assignAt > renameAt, 'memory assigned only after durable rename');
  assert.match(main, /return \{ ok: false, error: 'Could not save settings/);
  assert.match(main, /return \{ ok: false, error: 'Could not write the export file/);
});

test('static (main): IPC sender guard, permission denial, error surfacing', () => {
  const main = read('main.js');
  assert.match(main, /event\.sender !== win\.webContents/);
  assert.match(main, /setPermissionRequestHandler/);
  assert.match(main, /clipboard-sanitized-write/);
  assert.match(main, /will-attach-webview/);
  assert.match(main, /systemError:/);
  assert.match(main, /cancelled: queryCancelled/);
  assert.match(main, /while \(filled < buf\.length\)/, 'log tail read loops over short reads');
});

test('static (renderer): cancelled/incomplete status, cumulative drops, nav guard, save errors', () => {
  const app = read('app.js');
  assert.match(app, /Query cancelled/);
  assert.match(app, /Query incomplete/);
  assert.match(app, /followDroppedLocal \+=/);
  assert.match(app, /if \(navigating\) return false;/);
  assert.match(app, /if \(!r\.ok\) \{ \$\('settingsStatus'\)\.textContent = r\.error;/);
  assert.match(app, /Copy failed/);
});

test('repo hygiene: CSP hardening, gitignore, lockfile version, CI order', () => {
  const html = read('index.html');
  assert.match(html, /object-src 'none'/);
  assert.match(html, /base-uri 'none'/);
  assert.match(html, /form-action 'none'/);
  const ignore = read('.gitignore');
  for (const entry of ['node_modules/', 'dist/', 'release/', '.build-tmp/', '*.AppImage', '*.deb']) {
    assert.ok(ignore.includes(entry), `.gitignore missing ${entry}`);
  }
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  const ci = read('.github/workflows/test.yml');
  assert.ok(ci.indexOf('npm ci') > 0 && ci.indexOf('npm ci') < ci.indexOf('npm test'));
});
