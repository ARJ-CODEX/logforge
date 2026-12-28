// LogForge fresh6 regressions (A.R.J): Qwen fresh6 DO NOT SEND findings
// B1 preload onFollowEnded stripped the {id} payload, so the renderer
// ignored every ended event (live and queued) and claimed to follow a
// dead process. M1 journalctl --case-sensitive=no folds ASCII only:
// literal search "café" missed "CAFÉ" (verified on real journalctl).
// M2 the follow buffer safety trim cut to the last 1 MiB before
// splitting: parseable entries were discarded, the partial line left
// behind was uncounted, and a giant single line trimmed with dropped 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const root = path.join(import.meta.dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('B1: preload forwards the follow-ended payload (session id)', () => {
  const preload = read('preload.js');
  assert.match(preload,
    /onFollowEnded: cb => ipcRenderer\.on\('lf:follow-ended', \(_e, data\) => cb\(data\)\)/);
  // Every event bridge forwards its payload; none strips it.
  for (const line of preload.split('\n').filter(l => l.includes('ipcRenderer.on'))) {
    assert.match(line, /\(_e, data\) => cb\(data\)/, line);
  }
  // Renderer really keys ended handling on that id, live and queued.
  const app = read('app.js');
  assert.match(app, /queued\.some\(m => m\.kind === 'ended'\)/);
  assert.match(app, /if \(!data \|\| data\.id !== state\.followId\) return; \/\/ stale session/);
});

test('M1: literal grep pattern expands non-ASCII case variants', () => {
  assert.equal(core.escapeGrepLiteral('café'), 'caf(?:é|É)');
  assert.equal(core.escapeGrepLiteral('CAFÉ'), 'CAF(?:É|é)');
  assert.equal(core.escapeGrepLiteral('straße'), 'stra(?:ß|ẞ)e');
  assert.equal(core.escapeGrepLiteral('Σ'), '(?:σ|ς|Σ)');
  assert.equal(core.escapeGrepLiteral('plain text'), 'plain text'); // ASCII: --case-sensitive=no
  assert.equal(core.escapeGrepLiteral('a.b*c'), 'a\\.b\\*c'); // metachars still escaped
  assert.equal(core.escapeGrepLiteral('😀'), '😀'); // uncased passes through
  const args = core.buildJournalArgs(core.validateQuery({ search: 'café' }).query);
  assert.ok(args.includes('caf(?:é|É)'));
  assert.ok(args.includes('--case-sensitive=no'));
  // The expanded pattern matches both cases as a JS regex oracle.
  const re = new RegExp('^' + core.escapeGrepLiteral('café') + '$', 'i');
  assert.ok(re.test('CAFÉ') && re.test('café') && !re.test('cafe'));
});

test('M2: drain returns every complete line, however large the chunk', () => {
  const lines = Array.from({ length: 300000 },
    (_, i) => JSON.stringify({ MESSAGE: 'm' + i })).join('\n') + '\n';
  const r = core.drainFollowBuffer(lines);
  assert.equal(r.lines.length, 300000);
  assert.equal(r.dropped, 0);
  assert.equal(r.rest, '');
  assert.ok(r.lines.every(l => { try { JSON.parse(l); return true; } catch { return false; } }));
});

test('M2: over-cap unterminated remainder counted once, continuation skipped', () => {
  const cap = 1024;
  const r = core.drainFollowBuffer('{"ok":1}\n' + 'x'.repeat(cap + 1), false, cap);
  assert.deepEqual(r.lines, ['{"ok":1}']);
  assert.equal(r.dropped, 1);
  assert.equal(r.skipPartial, true);
  // Continuation of the discarded line is dropped up to its newline;
  // the next real line survives intact.
  const r2 = core.drainFollowBuffer('still-the-giant-line\n{"ok":2}\n', r.skipPartial, cap);
  assert.deepEqual(r2.lines, ['{"ok":2}']);
  assert.equal(r2.dropped, 0);
  assert.equal(r2.skipPartial, false);
  // No newline yet while skipping: everything held back, nothing parsed.
  const r3 = core.drainFollowBuffer('more-fragment', true, cap);
  assert.deepEqual(r3.lines, []);
  assert.equal(r3.skipPartial, true);
  // A remainder exactly at the cap is kept, not discarded.
  const r4 = core.drainFollowBuffer('y'.repeat(cap), false, cap);
  assert.equal(r4.rest.length, cap);
  assert.equal(r4.dropped, 0);
});

test('M2: main counts unreadable lines and forwards dropped-only updates', () => {
  const main = read('main.js');
  assert.match(main, /core\.drainFollowBuffer\(state\.buffer, state\.skipPartial\)/);
  assert.match(main, /catch \{ state\.dropped\+\+; \}/);
  assert.match(main, /state\.dropped === state\.droppedSent/);
  assert.ok(!main.includes('slice(-1024 * 1024)'), 'old trim must be gone');
});
