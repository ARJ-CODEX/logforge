'use strict';
// LogForge main process (A.R.J). Least-privilege IPC, execFile with fixed
// argument arrays only (no shell), tracked children killed on cancel/quit.
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const { installBackLaw, killChildrenAndWait, waitUntil, killChildTree, watchChildExit } = require('./back-law');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const core = require('./core');
const crypto = require('crypto');

const children = new Set();
let win = null;
let settings = core.validateSettings(null);
let lastRawJournal = '';       // bounded raw JSON of the last query, for statistics
let lastQuerySearch = '';
let queryChild = null;         // cancellable one-shot query
let follow = null;             // { child, paused, pending[], dropped, timer }

function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
async function loadSettings() {
  try { settings = core.validateSettings(JSON.parse(await fsp.readFile(settingsPath(), 'utf8'))); }
  catch { settings = core.validateSettings(null); }
  return settings;
}
async function saveSettings(next) {
  settings = core.validateSettings(next);
  await fsp.mkdir(path.dirname(settingsPath()), { recursive: true });
  // Unique exclusive temp per save: concurrent saves (or a planted symlink
  // at a fixed temp name) can never overwrite each other's pending record.
  const tmp = `${settingsPath()}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(settings, null, 2), { mode: 0o600, flag: 'wx' });
    await fsp.rename(tmp, settingsPath());
  } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  return settings;
}
function scannerPath() {
  const packaged = process.resourcesPath && path.join(process.resourcesPath, 'logforge-scan');
  if (packaged && fs.existsSync(packaged)) return packaged;
  const local = path.join(__dirname, 'bin', 'logforge-scan');
  return fs.existsSync(local) ? local : null;
}

// Run a fixed binary with a fixed-shape argument array. Bounded time + output.
function run(cmd, args, { timeoutMs = 20000, maxBytes = 32 * 1024 * 1024, input = null, cancellable = false } = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false, child, truncated = false;
    try { child = spawn(cmd, args, { stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: true }); }
    catch (e) { return resolve({ code: -1, out, err: String(e), truncated }); }
    children.add(child);
    if (cancellable) queryChild = child;
    let hardTimer = null;
    const timer = setTimeout(() => {
      killChildTree(child, 'SIGKILL');
      hardTimer = setTimeout(() => finish(-1), 1500);
    }, timeoutMs);
    const cancelExitWatch = watchChildExit(child, code => finish(code));
    child.stdout.on('data', d => {
      if (out.length < maxBytes) out += d; else truncated = true;
    });
    child.stderr.on('data', d => { if (err.length < 100000) err += d; });
    child.on('error', e => finish(-1, String(e && e.message || e)));
    child.on('close', code => finish(code == null ? -1 : code));
    if (input != null) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    function finish(code, e) {
      if (done) return; done = true;
      clearTimeout(timer); if (hardTimer) clearTimeout(hardTimer);
      cancelExitWatch(); children.delete(child);
      if (queryChild === child) queryChild = null;
      resolve({ code, out, err: e || err, truncated });
    }
  });
}

function permissionHint(errText, scope) {
  const t = String(errText || '');
  if (/No journal files were opened|Permission denied|not.*permitted/i.test(t)) {
    return 'The journal could not be opened with your current permissions. ' +
      'System journal access normally requires membership in the systemd-journal or adm group; ' +
      'LogForge never asks for administrator rights. User-scope logs may still be available.';
  }
  if (scope === 'system') return 'If system entries are missing, your account may not be in the systemd-journal or adm group. LogForge shows only what your account may read.';
  return '';
}

let queryBusy = false;
async function journalQuery(input) {
  // Main-process claim: a second query would overwrite queryChild (making
  // the first uncancellable) and race lastRawJournal for statistics.
  if (queryBusy) return { ok: false, busy: true,
    error: 'A journal query is already running. Cancel it or wait for it to finish.' };
  queryBusy = true;
  try { return await journalQueryClaimed(input); }
  finally { queryBusy = false; }
}
async function journalQueryClaimed(input) {
  const v = core.validateQuery(input);
  if (!v.ok) return { ok: false, error: v.error };
  const q = v.query;
  const r = await run('journalctl', core.buildJournalArgs(q), { cancellable: true });
  const { entries, bad } = core.parseJournalJson(r.out, q.lines);
  lastRawJournal = r.out.slice(0, 32 * 1024 * 1024);
  lastQuerySearch = q.search;
  return { ok: true, entries, bad, code: r.code, truncated: r.truncated,
    stderr: core.sanitizeText(r.err, 500), hint: permissionHint(r.err, q.scope),
    query: q, at: Date.now() };
}

function stopFollow() {
  if (!follow) return { ok: true, wasRunning: false };
  const f = follow; follow = null;
  clearInterval(f.timer);
  killChildTree(f.child, 'SIGTERM');
  // No unref(): an unref'd escalation timer may never fire while quitting.
  const t = setTimeout(() => killChildTree(f.child, 'SIGKILL'), 1500);
  if (f.child.once) f.child.once('close', () => clearTimeout(t));
  // Keep the child tracked until its close handler runs, so a confirmed
  // exit can wait for it instead of leaving an orphaned journalctl.
  return { ok: true, wasRunning: true, dropped: f.dropped };
}

function startFollow(input) {
  const v = core.validateQuery({ ...(input || {}), range: 'all' });
  if (!v.ok) return { ok: false, error: v.error };
  stopFollow();
  const q = v.query;
  let child;
  try { child = spawn('journalctl', core.buildJournalArgs(q, true), { stdio: ['ignore', 'pipe', 'pipe'], detached: true }); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  children.add(child);
  const state = { child, paused: false, pending: [], dropped: 0, buffer: '', timer: null };
  follow = state;
  child.stdout.on('data', d => {
    state.buffer += d;
    if (state.buffer.length > 4 * 1024 * 1024) {
      // Count what the safety trim discards instead of dropping silently.
      const cut = state.buffer.length - 1024 * 1024;
      state.dropped += (state.buffer.slice(0, cut).match(/\n/g) || []).length;
      state.buffer = state.buffer.slice(-1024 * 1024);
    }
    const lines = state.buffer.split('\n');
    state.buffer = lines.pop();
    const fresh = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try { const e = core.parseEntry(JSON.parse(line)); if (e) fresh.push(e); } catch {}
    }
    if (fresh.length) state.dropped += core.pushBounded(state.pending, fresh, core.FOLLOW_CAP);
  });
  child.stderr.on('data', () => {});
  child.on('error', () => { if (follow === state) stopFollow(); });
  child.on('close', () => {
    children.delete(child);
    if (follow === state) { clearInterval(state.timer); follow = null;
      if (win && !win.isDestroyed()) win.webContents.send('lf:follow-ended', {}); }
  });
  // Batch forwarding: at most 4 messages/second, each capped.
  state.timer = setInterval(() => {
    if (state.paused || !state.pending.length || !win || win.isDestroyed()) return;
    const batch = state.pending.splice(0, 500);
    win.webContents.send('lf:follow-batch', { entries: batch, dropped: state.dropped, buffered: state.pending.length });
  }, 250);
  return { ok: true, query: q };
}

async function listLogFiles() {
  const files = [];
  for (const name of core.LOG_FILE_ALLOWLIST) {
    const p = path.join('/var/log', name);
    try {
      const lst = await fsp.lstat(p);
      const real = await fsp.realpath(p);
      const realOk = path.dirname(real) === '/var/log' && core.LOG_FILE_ALLOWLIST.includes(path.basename(real));
      let readable = false;
      try { await fsp.access(p, fs.constants.R_OK); readable = true; } catch {}
      files.push({ name, size: lst.size, mtime: lst.mtimeMs, symlink: lst.isSymbolicLink(),
        regular: lst.isFile(), readable, allowed: realOk && lst.isFile() || (realOk && lst.isSymbolicLink()) });
    } catch { /* not present on this system */ }
  }
  return { ok: true, files };
}

async function readLogFile(input) {
  const v = core.validateLogFileName(input && input.name);
  if (!v.ok) return { ok: false, error: v.error };
  const p = path.join('/var/log', v.name);
  let real;
  try { real = await fsp.realpath(p); } catch { return { ok: false, error: 'File not found.' }; }
  if (path.dirname(real) !== '/var/log' || !core.LOG_FILE_ALLOWLIST.includes(path.basename(real))) {
    return { ok: false, error: 'Refused: this link points outside the LogForge allowlist.' };
  }
  let handle;
  try {
    handle = await fsp.open(real, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) return { ok: false, error: 'Not a regular file.' };
    const cap = 2 * 1024 * 1024; // tail-read at most 2 MiB
    const start = Math.max(0, stat.size - cap);
    const buf = Buffer.alloc(Math.min(stat.size, cap));
    await handle.read(buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1); // drop partial first line
    const entries = core.parsePlainLog(text, core.MAX_LINES);
    return { ok: true, name: v.name, size: stat.size, tailBytes: buf.length,
      truncatedHead: start > 0, entries };
  } catch (e) {
    return { ok: false, error: e.code === 'EACCES'
      ? 'Permission denied. Your account cannot read this file; LogForge does not use administrator rights.'
      : String(e.message || e) };
  } finally { if (handle) await handle.close().catch(() => {}); }
}

async function systemInfo() {
  const [groups, usage] = await Promise.all([
    run('id', ['-Gn'], { timeoutMs: 5000, maxBytes: 10000 }),
    run('journalctl', ['--disk-usage', '--no-pager'], { timeoutMs: 8000, maxBytes: 10000 }),
  ]);
  const groupList = core.sanitizeText(groups.out, 1000).trim().split(/\s+/).filter(Boolean);
  const uid = process.getuid ? process.getuid() : null;
  return { ok: true, hostname: os.hostname(), user: os.userInfo().username, uid,
    groups: groupList,
    likelySystemJournalAccess: uid === 0 || groupList.includes('systemd-journal') || groupList.includes('adm'),
    diskUsage: core.sanitizeText(usage.out, 200).trim(),
    engine: scannerPath() ? 'rust' : 'fallback' };
}

async function statistics() {
  const search = lastQuerySearch;
  const bin = scannerPath();
  if (bin && lastRawJournal) {
    const offsetMin = -new Date().getTimezoneOffset();
    const r = await run(bin, [search, String(offsetMin)],
      { timeoutMs: 15000, maxBytes: 1000000, input: lastRawJournal });
    if (r.code === 0) {
      try { return { ok: true, engine: 'rust', stats: JSON.parse(r.out), search }; } catch {}
    }
  }
  const { entries } = core.parseJournalJson(lastRawJournal, core.MAX_LINES);
  return { ok: true, engine: 'fallback', stats: core.computeStats(entries, search), search };
}

/* Back law (2026-12-17): closing the window asks Stay / Exit first,
   with stronger wording while work is running; a confirmed exit runs
   cleanup and waits for it, leaving no zombie processes. */
let backLawBusy = 0;
function backLawTrack(fn) {
  backLawBusy++;
  return Promise.resolve().then(fn).finally(() => { backLawBusy--; });
}
const backLaw = installBackLaw({
  app, dialog, ipcMain, appName: 'LogForge',
  runningDetail: 'Live follow mode or a journal query is running. Exiting will stop it.',
  getRunning: () => !!follow || !!queryChild,
  cleanup: async () => {
    stopFollow();
        await killChildrenAndWait(children);
  },
});
function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 840, minWidth: 720, minHeight: 560,
    backgroundColor: '#0a0a0c', title: 'LogForge',
    icon: path.join(__dirname, 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  backLaw.guard(win);
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => { win = null; stopFollow(); });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    await loadSettings();
    ipcMain.handle('lf:query', (_e, input) => journalQuery(input));
    ipcMain.handle('lf:cancel', () => {
      if (queryChild) { killChildTree(queryChild, 'SIGKILL'); return { ok: true, cancelled: true }; }
      return { ok: true, cancelled: false };
    });
    ipcMain.handle('lf:follow-start', (_e, input) => startFollow(input));
    ipcMain.handle('lf:follow-pause', (_e, input) => {
      if (!follow) return { ok: false, error: 'Follow mode is not running.' };
      follow.paused = !!(input && input.paused);
      return { ok: true, paused: follow.paused, buffered: follow.pending.length, dropped: follow.dropped };
    });
    ipcMain.handle('lf:follow-stop', () => stopFollow());
    ipcMain.handle('lf:boots', async () => {
      const r = await run('journalctl', ['--list-boots', '--no-pager'], { timeoutMs: 10000, maxBytes: 500000 });
      return { ok: true, boots: core.parseBoots(r.out), hint: permissionHint(r.err, 'all') };
    });
    ipcMain.handle('lf:failed', async () => {
      const [sys, usr] = await Promise.all([
        run('systemctl', ['--failed', '--no-pager', '--plain', '--no-legend'], { timeoutMs: 10000, maxBytes: 500000 }),
        run('systemctl', ['--user', '--failed', '--no-pager', '--plain', '--no-legend'], { timeoutMs: 10000, maxBytes: 500000 }),
      ]);
      return { ok: true, system: core.parseFailedUnits(sys.out), user: core.parseFailedUnits(usr.out),
        userError: usr.code !== 0 ? core.sanitizeText(usr.err, 300) : '' };
    });
    ipcMain.handle('lf:units', async () => {
      const [sys, usr] = await Promise.all([
        run('systemctl', ['list-units', '--all', '--no-pager', '--plain', '--no-legend'], { timeoutMs: 10000, maxBytes: 2000000 }),
        run('systemctl', ['--user', 'list-units', '--all', '--no-pager', '--plain', '--no-legend'], { timeoutMs: 10000, maxBytes: 2000000 }),
      ]);
      return { ok: true, units: core.parseUnitNames(sys.out + '\n' + usr.out) };
    });
    ipcMain.handle('lf:files', () => listLogFiles());
    ipcMain.handle('lf:file-read', (_e, input) => readLogFile(input));
    ipcMain.handle('lf:stats', () => statistics());
    ipcMain.handle('lf:sysinfo', () => systemInfo());
    ipcMain.handle('lf:settings-get', () => settings);
    ipcMain.handle('lf:settings-set', (_e, input) => saveSettings(input));
    ipcMain.handle('lf:export', async (_e, input) => {
      const kind = input && input.kind;
      if (!['txt', 'json'].includes(kind)) return { ok: false, error: 'Invalid export type.' };
      const entries = core.validateExportEntries(input.entries);
      const exportTruncated = Array.isArray(input.entries) && input.entries.length > entries.length;
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: 'Export LogForge entries',
        defaultPath: `logforge-export.${kind}`,
        filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      const body = kind === 'txt' ? core.exportText(entries)
        : JSON.stringify({ app: 'LogForge', owner: 'A.R.J', exportedAt: new Date().toISOString(),
            entries: entries.map(e => ({ ...e, priorityName: core.PRIORITIES[e.priority] })) }, null, 2);
      await fsp.writeFile(filePath, body, 'utf8');
      return { ok: true, filePath, count: entries.length, truncated: exportTruncated };
    });
    ipcMain.handle('lf:open-github', () => shell.openExternal('https://github.com/ARJ-CODEX'));
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
function killChildren() {
  stopFollow();
  for (const c of children) killChildTree(c, 'SIGKILL');
  children.clear();
}
app.on('before-quit', killChildren);
app.on('window-all-closed', () => { killChildren(); if (process.platform !== 'darwin') app.quit(); });
