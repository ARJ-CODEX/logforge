// LogForge MiniMax-review regressions (A.R.J, 2026-12-24). Renderer checks
// are static guards (app.js needs a DOM/Electron bridge to import); the Rust
// equivalence limits and settings behaviour are exercised for real.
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

test('static (renderer B1): boot query is labelled and only runs after navigation succeeds', () => {
  const app = read('app.js');
  assert.match(app, /if \(await showView\('journal'\)\) \{ \$\('qRange'\)\.value = 'boot'; runQuery\(cells\[1\]\); \}/);
  assert.match(app, /boot \$\{String\(bootOverride\)\.slice\(0, 8\)\}/);
  assert.match(app, /if \(queryRunning\) return false;/, 'renderer queries cannot double-fire');
});

test('static (renderer B2): Kernel re-queries on entry and Journal re-queries after Kernel', () => {
  const app = read('app.js');
  assert.match(app, /if \(view === 'kernel' && !state\.suppressAutoQuery\) runQuery\(\);/);
  assert.match(app, /if \(view === 'journal' && prevView === 'kernel' && !state\.suppressAutoQuery\) runQuery\(\);/);
});

test('static (renderer B3): entering Files resets to the list panel', () => {
  const app = read('app.js');
  const loadFiles = app.slice(app.indexOf('async function loadFiles()'));
  assert.match(loadFiles.slice(0, 200),
    /\$\('filesPanel'\)\.hidden = false; \$\('fileViewPanel'\)\.hidden = true;/);
  assert.match(app, /\$\('fileBack'\)\.addEventListener/, 'file view keeps its Back to files button');
});

test('static (renderer B4): wrap toggle persists, syncs Settings, reverts on save failure', () => {
  const app = read('app.js');
  assert.match(app, /settingsSet\(\{ \.\.\.state\.settings, wrap \}\)/);
  assert.match(app, /\$\('sWrap'\)\.checked = value;/);
  assert.match(app, /state\.settings = r\.settings;/);
  assert.match(app, /paint\(prev\);/, 'failed save restores the previous wrap state');
  assert.match(app, /Could not save wrap setting/);
});

test('settings behaviour: wrap survives a validate/save round-trip both ways', () => {
  assert.equal(core.validateSettings({ wrap: false }).wrap, false);
  assert.equal(core.validateSettings({ wrap: true }).wrap, true);
  assert.equal(core.validateSettings({}).wrap, true);
});

test('docs/version consistency: Cargo, changelog, release notes, Rust assessment', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(read('rust/Cargo.toml'), new RegExp(`version = "${pkg.version}"`));
  assert.match(read('rust/Cargo.lock'),
    new RegExp(`name = "logforge-scan"\\nversion = "${pkg.version}"`));
  const changelog = read('CHANGELOG.md');
  const section101 = changelog.slice(changelog.indexOf('## 1.0.1'), changelog.indexOf('## 1.0.0'));
  assert.ok(!section101.includes('Owner:'), 'no stray Owner line inside the 1.0.1 section');
  const notes = read('RELEASE_NOTES.md');
  assert.ok(!notes.includes('Follow/query child processes are terminated on stop, view change'));
  assert.match(notes, /a running query is terminated on cancel and app close/);
  const rust = read('docs/RUST_ASSESSMENT.md');
  assert.match(rust, /byte-identical between implementations in every measured run/);
  assert.match(rust, /OSC escape/);
  assert.match(rust, /malformed\s+brace-delimited line/);
  assert.match(rust, /duplicate keys \(last wins\)/);
  assert.match(rust, /same code-unit order in both implementations/);
  // libasound2 is provided by libasound2t64 on Ubuntu 24.04 (verified with
  // apt-cache: Provides: libasound2), so the .deb dependency stays as-is.
  assert.ok(pkg.build.deb.depends.includes('libasound2'));
});

test('behavioural: documented Rust/JS divergences match the shipped helper', () => {
  const bin = path.join(root, 'bin', 'logforge-scan');
  if (!fs.existsSync(bin)) return; // JS fallback covers a missing helper
  const run = (text, search = '') => {
    const { entries, bad } = core.parseJournalJson(text);
    const r = spawnSync(bin, [search, '0'], { input: text, encoding: 'utf8' });
    assert.equal(r.status, 0);
    return { js: core.computeStats(entries, search), bad, rs: JSON.parse(r.stdout) };
  };
  // OSC terminated by ST: both strip it and match (fixed in 1.0.6).
  const osc = run(JSON.stringify(
    { MESSAGE: '\x1b]8;;http://x\x1b\\needle\x1b]8;;\x1b\\', PRIORITY: '6' }), 'needle');
  assert.equal(osc.js.matches, 1);
  assert.equal(osc.rs.matches, 1);
  // Malformed brace-delimited line: both count it unreadable (1.0.9
  // parser rewrite; the old substring helper counted it as an entry).
  const brace = run('{not json}');
  assert.equal(brace.js.total, 0);
  assert.equal(brace.bad, 1);
  assert.equal(brace.rs.total, 0);
  // topUnits tie-break: code-unit order in both (aligned in 1.0.6).
  const tie = run([
    JSON.stringify({ MESSAGE: 'x', PRIORITY: '6', _SYSTEMD_UNIT: 'Z.service' }),
    JSON.stringify({ MESSAGE: 'x', PRIORITY: '6', _SYSTEMD_UNIT: 'a.service' }),
  ].join('\n'));
  assert.deepEqual(tie.js.topUnits.map(u => u.unit), ['Z.service', 'a.service']);
  assert.deepEqual(tie.rs.topUnits.map(u => u.unit), ['Z.service', 'a.service']);
});
