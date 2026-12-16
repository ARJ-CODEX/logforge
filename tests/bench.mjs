// Rust assessment benchmark (A.R.J): parse + statistics + literal search over a
// large synthetic journal export, JavaScript vs the Rust helper.
// Run: node tests/bench.mjs   (expects bin/logforge-scan to exist)
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');

const N = 200000;
const units = ['ssh.service', 'cron.service', 'kernel', 'systemd-logind.service',
  'NetworkManager.service', 'dbus.service', 'user@1000.service', 'init.scope'];
const words = ['started', 'stopped', 'error reading config', 'connection closed',
  'session opened', 'warning: retrying', 'checkpoint complete', 'failed to load module'];
let seed = 42;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const lines = [];
const base = Date.UTC(2026, 11, 16, 0, 0, 0);
for (let i = 0; i < N; i++) {
  lines.push(JSON.stringify({
    __REALTIME_TIMESTAMP: String((base + Math.floor(rnd() * 86400000)) * 1000),
    PRIORITY: String(Math.floor(rnd() * 8)),
    _SYSTEMD_UNIT: units[Math.floor(rnd() * units.length)],
    _PID: String(100 + Math.floor(rnd() * 5000)),
    MESSAGE: words[Math.floor(rnd() * words.length)] + ' #' + i,
  }));
}
const raw = lines.join('\n') + '\n';
console.log(`synthetic journal: ${N} entries, ${(raw.length / 1048576).toFixed(1)} MiB`);

function jsStats() {
  const { entries } = core.parseJournalJson(raw, N);
  return core.computeStats(entries, 'error');
}
function rustStats() {
  const offsetMin = -new Date().getTimezoneOffset();
  const r = spawnSync(new URL('../bin/logforge-scan', import.meta.url).pathname,
    ['error', String(offsetMin)], { input: raw, encoding: 'utf8', maxBuffer: 1048576 });
  if (r.status !== 0) throw new Error('rust helper failed: ' + r.stderr);
  return JSON.parse(r.stdout);
}

const js = jsStats(), rs = rustStats();
const identical = JSON.stringify(js) === JSON.stringify(rs);
console.log('identical output:', identical);
if (!identical) { console.log('JS  ', JSON.stringify(js)); console.log('RUST', JSON.stringify(rs)); }

function timeit(label, fn, runs) {
  fn(); // warm up
  const t0 = performance.now();
  for (let i = 0; i < runs; i++) fn();
  const per = (performance.now() - t0) / runs;
  console.log(`${label}: ${per.toFixed(1)} ms per run (${runs} runs)`);
  return per;
}
const jsMs = timeit('JavaScript parse+stats+search', jsStats, 10);
const rsMs = timeit('Rust helper (incl. spawn + stdin)', rustStats, 10);
console.log(`speedup: ${(jsMs / rsMs).toFixed(2)}x`);
console.log(JSON.stringify({ entries: N, identical, jsMs: +jsMs.toFixed(1),
  rustMs: +rsMs.toFixed(1), speedup: +(jsMs / rsMs).toFixed(2) }));
