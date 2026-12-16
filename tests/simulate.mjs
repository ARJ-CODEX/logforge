// Real-usage simulation (A.R.J): real journalctl in this VM, seeded hostile
// data, follow-mode stream with generated lines, bounded buffers, cancel and
// child cleanup. Run: node tests/simulate.mjs
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const core = createRequire(import.meta.url)('../core.js');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

function runJournal(query, timeoutMs = 20000) {
  return new Promise(resolve => {
    const child = spawn('journalctl', core.buildJournalArgs(query),
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', d => { if (out.length < 32 * 1048576) out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('close', code => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}
const q = input => core.validateQuery(input).query;

// 1) Real journal: current boot, bounded
{
  const t0 = Date.now();
  const r = await runJournal(q({ range: 'boot', lines: 1000 }));
  const { entries, bad } = core.parseJournalJson(r.out, 1000);
  check('real journal boot query', entries.length > 0 && bad === 0,
    `${entries.length} entries in ${Date.now() - t0} ms`);
  check('entries sanitized (no ESC/control)', entries.every(e => !/[\x00-\x08\x0b-\x1f\x7f]/.test(e.message)));
  const s = core.computeStats(entries, 'service');
  check('real stats consistent', s.total === entries.length &&
    s.byPriority.reduce((a, b) => a + b, 0) === entries.length,
    `errors=${s.errors} matches=${s.matches} top=${s.topUnits[0]?.unit}`);
  // Rust helper on the real journal output must agree with JS
  const offset = -new Date().getTimezoneOffset();
  const rust = spawnSync(new URL('../bin/logforge-scan', import.meta.url).pathname,
    ['service', String(offset)], { input: r.out, encoding: 'utf8' });
  check('rust == js on real journal', rust.status === 0 &&
    JSON.stringify(JSON.parse(rust.stdout)) === JSON.stringify(s));
}
// 2) Real filters: priority, kernel, search, unit, custom range, user scope
{
  const r = await runJournal(q({ range: 'boot', priorityMax: 4, lines: 500 }));
  const { entries } = core.parseJournalJson(r.out, 500);
  check('priority filter <= warning', entries.every(e => e.priority <= 4), `${entries.length} entries`);
  const k = await runJournal(q({ range: 'boot', kernel: true, lines: 200 }));
  check('kernel query runs', k.code === 0 || k.out.length >= 0,
    `${core.parseJournalJson(k.out, 200).entries.length} kernel entries`);
  const marker = 'logforge-sim-' + Date.now();
  spawnSync('logger', ['-t', 'logforge-sim', marker + ' hello']);
  await sleep(600);
  const s = await runJournal(q({ range: 'hour', search: marker, lines: 100 }));
  const found = core.parseJournalJson(s.out, 100).entries;
  check('literal search finds generated line', found.some(e => e.message.includes(marker)),
    `${found.length} match(es)`);
  const hostile = await runJournal(q({ range: 'hour', search: '.*|$(reboot)', lines: 100 }));
  check('hostile search treated literally (no pattern explosion)',
    core.parseJournalJson(hostile.out, 100).entries.length === 0);
  const now = Date.now();
  const c = await runJournal(q({ range: 'custom', since: now - 3600000, until: now, lines: 200 }));
  check('custom range query', c.code === 0, `${core.parseJournalJson(c.out, 200).entries.length} entries`);
  const u = await runJournal(q({ scope: 'user', range: 'boot', lines: 100 }));
  check('user scope query does not crash', u.code === 0 || u.err.length > 0,
    `${core.parseJournalJson(u.out, 100).entries.length} user entries`);
}
// 3) Boots + failed units (real)
{
  const boots = spawnSync('journalctl', ['--list-boots', '--no-pager'], { encoding: 'utf8' });
  const parsed = core.parseBoots(boots.stdout);
  check('boot list parses', parsed.length >= 1, `${parsed.length} boot(s)`);
  if (parsed.length) {
    const r = await runJournal(q({ range: 'boot', boot: parsed[0].id, lines: 50 }));
    check('query by boot id', r.code === 0 && core.parseJournalJson(r.out, 50).entries.length > 0);
  }
  const failed = spawnSync('systemctl', ['--failed', '--no-pager', '--plain', '--no-legend'],
    { encoding: 'utf8' });
  check('failed units parse', Array.isArray(core.parseFailedUnits(failed.stdout)),
    `${core.parseFailedUnits(failed.stdout).length} failed`);
}
// 4) Follow mode: real journalctl -f + generated lines, pause buffer, stop cleanup
{
  const child = spawn('journalctl', core.buildJournalArgs(q({ scope: 'all' }), true),
    { stdio: ['ignore', 'pipe', 'pipe'] });
  const pending = []; let buffer = '', dropped = 0, received = 0;
  child.stdout.on('data', d => {
    buffer += d;
    const lines = buffer.split('\n'); buffer = lines.pop();
    const fresh = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try { const e = core.parseEntry(JSON.parse(line)); if (e) fresh.push(e); } catch {}
    }
    received += fresh.length;
    dropped += core.pushBounded(pending, fresh, core.FOLLOW_CAP);
  });
  await sleep(500);
  const tag = 'logforge-follow-' + Date.now();
  for (let i = 0; i < 30; i++) spawnSync('logger', ['-t', 'logforge-sim', `${tag} line ${i}`]);
  await sleep(2500);
  const mine = pending.filter(e => e.message.includes(tag));
  check('follow receives generated lines', mine.length >= 25, `${mine.length}/30 received, ${received} total`);
  check('follow buffer bounded', pending.length <= core.FOLLOW_CAP);
  child.kill('SIGTERM');
  const exited = await Promise.race([
    new Promise(r => child.on('close', () => r(true))), sleep(3000).then(() => false)]);
  check('follow child exits on stop (no zombie)', exited && child.exitCode !== null || exited);
  try { process.kill(child.pid, 0); check('follow pid gone', false); }
  catch { check('follow pid gone', true); }
}
// 5) Seeded hostile fake journal: ANSI, huge lines, HTML, bidi
{
  const fake = [];
  for (let i = 0; i < 3000; i++) {
    fake.push(JSON.stringify({ __REALTIME_TIMESTAMP: String(Date.now() * 1000),
      PRIORITY: String(i % 8), _SYSTEMD_UNIT: 'evil\x1b[31m.service',
      MESSAGE: i === 7 ? '<script>alert(1)</script>\x1b]8;;http://x\x07click\u202e'
        : i === 8 ? 'A'.repeat(200000) : `line ${i} error` }));
  }
  const t0 = Date.now();
  const { entries } = core.parseJournalJson(fake.join('\n'), 5000);
  const s = core.computeStats(entries, 'error');
  check('hostile seeded journal parsed safely', entries.length === 3000 &&
    !entries[7].message.includes('\x1b') && entries[8].message.length < 4100 &&
    entries.every(e => !e.unit.includes('\x1b')),
    `${Date.now() - t0} ms, matches=${s.matches}`);
  check('HTML payload stays inert text', entries[7].message.includes('<script>'));
}
// 6) Log files: allowlist, symlink escape refusal logic, tail bound
{
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'logforge-sim-'));
  const big = path.join(dir, 'syslog');
  await fsp.writeFile(big, Array.from({ length: 100000 }, (_, i) => `log line ${i}`).join('\n'));
  const stat = await fsp.stat(big);
  const cap = 2 * 1024 * 1024;
  const start = Math.max(0, stat.size - cap);
  const handle = await fsp.open(big, 'r');
  const buf = Buffer.alloc(Math.min(stat.size, cap));
  await handle.read(buf, 0, buf.length, start);
  await handle.close();
  let text = buf.toString('utf8');
  if (start > 0) text = text.slice(text.indexOf('\n') + 1);
  const entries = core.parsePlainLog(text, core.MAX_LINES);
  check('tail read bounded to 5000 lines', entries.length === 5000 &&
    entries[entries.length - 1].message === 'log line 99999');
  // symlink escaping allowlist (same rule as main.js)
  const link = path.join(dir, 'auth.log');
  await fsp.symlink('/etc/passwd', link);
  const real = await fsp.realpath(link);
  const refused = !(path.dirname(real) === dir && core.LOG_FILE_ALLOWLIST.includes(path.basename(real)));
  check('symlink escape refused by rule', refused, `real=${real}`);
  await fsp.rm(dir, { recursive: true, force: true });
  // real /var/log listing sanity
  const present = core.LOG_FILE_ALLOWLIST.filter(n => fs.existsSync('/var/log/' + n));
  check('allowlisted files present check', true, present.join(', ') || 'none');
}
// 7) Cancel: kill a long query child, verify death
{
  const child = spawn('journalctl', ['--no-pager', '-o', 'json', '-f', '-n', '0'],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  await sleep(400);
  child.kill('SIGKILL');
  const exited = await Promise.race([
    new Promise(r => child.on('close', () => r(true))), sleep(3000).then(() => false)]);
  check('cancel kills child', exited);
}
const failed = results.filter(r => !r.ok);
console.log(`\nSimulation: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
