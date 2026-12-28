'use strict';
// LogForge main process (A.R.J). Least-privilege IPC, execFile with fixed
// argument arrays only (no shell), tracked children killed on cancel/quit.
const { app, BrowserWindow, ipcMain, shell, dialog, session, Notification } = require('electron');
const { installBackLaw, killChildrenAndWait, waitUntil, killChildTree, watchChildExit } = require('./back-law');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const core = require('./core');
const crypto = require('crypto');
const { StringDecoder } = require('string_decoder');

const children = new Set();
let win = null;
let settings = core.validateSettings(null);
let lastRawJournal = '';       // bounded raw JSON of the last query, for statistics
let lastQuerySearch = '';
let lastQuerySearchMode = 'literal';
let lastEntries = [];          // filtered entries of the last query (regex/stats/timeline)
let userData = core.emptyUserData(); // presets, alert rules, bookmarks
let queryChild = null;         // cancellable one-shot query
let follow = null;             // { child, paused, pending[], dropped, timer, id }
let followSeq = 0;             // session id: stale batches/ended are dropped


// Move a corrupt record aside without ever overwriting an existing
// backup: rename() silently replaces the destination, so a same-
// millisecond backup name (or a planted file at that name) destroyed
// the previous corrupt copy. link() fails if the destination exists;
// retry with a fresh random suffix, then unlink the original.
async function backupCorruptFile(file) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const dest = `${file}.corrupt-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    try {
      await fsp.link(file, dest);
      await fsp.unlink(file);
      return dest;
    } catch (e) {
      if (e && e.code === 'EEXIST') continue;
      return null;
    }
  }
  return null;
}
// Put a backup back only if nothing has taken its place meanwhile:
// rename() would overwrite a record saved after the backup was made.
async function restoreBackupFile(backupPath, file) {
  try {
    await fsp.link(backupPath, file);
    await fsp.unlink(backupPath).catch(() => {});
    return true;
  } catch { return false; }
}

function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
async function readBounded(file, maxBytes) {
  // Bounded read, not stat-then-readFile: a file that grows between the
  // stat and the read must not be loaded whole into memory.
  const handle = await fsp.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('oversized or not a file');
    const buf = Buffer.alloc(maxBytes + 1);
    let filled = 0;
    while (filled < buf.length) {
      const { bytesRead } = await handle.read(buf, filled, buf.length - filled, filled);
      if (!bytesRead) break;
      filled += bytesRead;
    }
    if (filled > maxBytes) throw new Error('oversized or not a file');
    return buf.subarray(0, filled).toString('utf8');
  } finally { await handle.close().catch(() => {}); }
}
async function loadSettings() {
  let raw = null;
  try { raw = await readBounded(settingsPath(), 64 * 1024); }
  catch (e) { if (e && e.code !== 'ENOENT') raw = ''; /* corrupt/oversized: backed up below */ }
  if (raw != null) {
    try { settings = core.validateSettings(JSON.parse(raw)); return settings; }
    catch {
      // Corrupt settings: keep a backup copy instead of silently resetting
      // and overwriting the only record on the next save.
      await backupCorruptFile(settingsPath());
    }
  }
  settings = core.validateSettings(null);
  return settings;
}
let settingsSaveChain = Promise.resolve();
function saveSettings(next) {
  // Serialize saves: two overlapping saves must not rename out of order and
  // leave the older record on disk while memory holds the newer one.
  const job = settingsSaveChain.then(() => saveSettingsNow(next));
  settingsSaveChain = job.catch(() => {});
  return job;
}
async function saveSettingsNow(next) {
  const validated = core.validateSettings(next);
  await fsp.mkdir(path.dirname(settingsPath()), { recursive: true });
  // Unique exclusive temp per save: concurrent saves (or a planted symlink
  // at a fixed temp name) can never overwrite each other's pending record.
  const tmp = `${settingsPath()}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(validated, null, 2), { mode: 0o600, flag: 'wx' });
    await fsp.rename(tmp, settingsPath());
  } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  // Assign only after the rename succeeded: a failed save (full disk,
  // permissions) must not make settings-get report unsaved values as saved.
  settings = validated;
  return settings;
}

function userDataPath() { return path.join(app.getPath('userData'), 'user-data.json'); }
async function loadUserData() {
  let raw = null;
  try { raw = await readBounded(userDataPath(), 8 * 1024 * 1024); }
  catch (e) { if (e && e.code !== 'ENOENT') raw = ''; }
  if (raw != null) {
    let parsed = null;
    try { parsed = JSON.parse(raw); } catch { /* backed up below */ }
    if (parsed && typeof parsed === 'object') {
      const v = core.validateUserData(parsed);
      if (v.ok) { userData = v.data; return userData; }
      // One invalid stored item must not wipe everything: back up the
      // original file, keep every item that still validates, and persist
      // the salvaged record immediately. Salvage that lives only in
      // memory is lost if the app closes before the next save, because
      // the original file has already been renamed away.
      const backupPath = await backupCorruptFile(userDataPath());
      const salvaged = core.salvageUserData(parsed).data;
      if (!backupPath) {
        // The original could not be moved aside; writing the salvaged
        // record now would destroy the only copy of the dropped items.
        // Keep salvage in memory and leave the file for the next launch.
        userData = salvaged;
        return userData;
      }
      try {
        const saved = await saveUserDataNow(salvaged);
        if (!saved.ok) throw new Error(saved.error || 'salvage save rejected');
      } catch {
        // Persisting failed: put the original back (without overwriting
        // anything saved meanwhile) so the next launch retries salvage
        // instead of starting from an empty record.
        await restoreBackupFile(backupPath, userDataPath());
        userData = salvaged;
      }
      return userData;
    }
    await backupCorruptFile(userDataPath());
  }
  userData = core.emptyUserData();
  return userData;
}
let userDataSaveChain = Promise.resolve();
function saveUserData(next) {
  const job = userDataSaveChain.then(() => saveUserDataNow(next));
  userDataSaveChain = job.catch(() => {});
  return job;
}
async function saveUserDataNow(next) {
  const v = core.validateUserData(next);
  if (!v.ok) return v;
  await fsp.mkdir(path.dirname(userDataPath()), { recursive: true });
  const tmp = `${userDataPath()}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(v.data, null, 2), { mode: 0o600, flag: 'wx' });
    await fsp.rename(tmp, userDataPath());
  } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  userData = v.data; // assign only after durable rename, like settings
  return { ok: true, data: userData };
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
      hardTimer = setTimeout(() => finish(-1, null, true), 1500);
    }, timeoutMs);
    const cancelExitWatch = watchChildExit(child, code => finish(code, null, true));
    // StringDecoder: a multi-byte UTF-8 character split across pipe chunks
    // must not become replacement characters in the parsed journal JSON.
    const outDec = new StringDecoder('utf8'), errDec = new StringDecoder('utf8');
    child.stdout.on('data', d => {
      const text = outDec.write(d);
      if (out.length + text.length <= maxBytes) out += text;
      else { out += text.slice(0, Math.max(0, maxBytes - out.length)); truncated = true; }
    });
    child.stderr.on('data', d => { if (err.length < 100000) err = (err + errDec.write(d)).slice(0, 100000); });
    child.on('error', e => finish(-1, String(e && e.message || e), true));
    child.on('close', code => { out += outDec.end(); err += errDec.end(); finish(code == null ? -1 : code); });
    if (input != null) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    function finish(code, e, killGroup = false) {
      if (done) return; done = true;
      // Settling without 'close' (timeout / exit-grace / spawn error) means
      // a grandchild may still hold the pipes: kill the whole group so it
      // is not orphaned once this child leaves the tracked set.
      if (killGroup) killChildTree(child, 'SIGKILL');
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
let queryCancelled = false;
async function journalQuery(input) {
  // Main-process claim: a second query would overwrite queryChild (making
  // the first uncancellable) and race lastRawJournal for statistics.
  if (queryBusy) return { ok: false, busy: true,
    error: 'A journal query is already running. Cancel it or wait for it to finish.' };
  queryBusy = true; queryCancelled = false;
  try { return await journalQueryClaimed(input); }
  finally { queryBusy = false; }
}
async function journalQueryClaimed(input) {
  const v = core.validateQuery(input);
  if (!v.ok) return { ok: false, error: v.error };
  const q = v.query;
  const r = await run('journalctl', core.buildJournalArgs(q), { cancellable: true });
  const parsed = core.parseJournalJson(r.out, q.lines);
  // Regex mode: journalctl returned the bounded unfiltered set; filter here
  // with the safe compiler (pattern never reaches journalctl).
  const regexScan = q.searchMode === 'regex'
    ? core.filterBySearchTimed(parsed.entries, q.search, 'regex') : null;
  const entries = regexScan ? regexScan.entries : parsed.entries;
  const bad = parsed.bad;
  lastRawJournal = r.out.slice(0, 32 * 1024 * 1024);
  lastQuerySearch = q.search;
  lastQuerySearchMode = q.searchMode;
  lastEntries = entries;
  return { ok: true, entries, bad, code: r.code, cancelled: queryCancelled, truncated: r.truncated,
    regexTimedOut: !!(regexScan && regexScan.timedOut),
    regexScanned: regexScan ? regexScan.scanned : null,
    regexTotal: regexScan ? parsed.entries.length : null,
    fetched: parsed.entries.length, linesCap: q.lines,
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
  const state = { child, paused: false, pending: [], dropped: 0, droppedSent: 0,
    buffer: '', skipPartial: false, timer: null,
    id: ++followSeq,
    alertState: { lastByRule: new Map(), recent: [] }, alertSuppressed: 0 };
  follow = state;
  const followDec = new StringDecoder('utf8');
  child.stdout.on('data', d => {
    state.buffer += followDec.write(d);
    // Complete lines are always parsed; only an over-cap unterminated
    // remainder is discarded (counted, continuation skipped).
    const drained = core.drainFollowBuffer(state.buffer, state.skipPartial);
    state.buffer = drained.rest;
    state.skipPartial = drained.skipPartial;
    state.dropped += drained.dropped;
    let fresh = [];
    for (const line of drained.lines) {
      if (!line.trim()) continue;
      try {
        const e = core.parseEntry(JSON.parse(line));
        if (e) fresh.push(e); else state.dropped++;
      } catch { state.dropped++; } // unreadable line: counted, never silent
    }
    if (q.searchMode === 'regex' && q.search) {
      const scan = core.filterBySearchTimed(fresh, q.search, 'regex', 500);
      if (scan.timedOut) state.dropped += fresh.length - scan.scanned;
      fresh = scan.entries;
    }
    if (fresh.length) {
      // Alert rules read the live store, so edits apply without restarting
      // follow. Evaluation is rate-limited in core (cooldown + global cap).
      const { alerts, suppressed, unevaluated } = core.evaluateAlertRules(
        fresh, userData.alertRules, state.alertState);
      state.alertSuppressed += suppressed;
      state.alertUnevaluated = (state.alertUnevaluated || 0) + (unevaluated || 0);
      if ((alerts.length || suppressed || unevaluated) && win && !win.isDestroyed()) {
        win.webContents.send('lf:follow-alerts',
          { id: state.id, alerts, suppressed: state.alertSuppressed,
            unevaluated: state.alertUnevaluated });
        if (userData.notifyAlerts && Notification.isSupported()) {
          for (const a of alerts) {
            new Notification({ title: `LogForge alert: ${a.ruleName}`,
              body: `${a.priorityName}${a.unit ? ' ' + a.unit : ''}: ${a.message}`.slice(0, 240) }).show();
          }
        }
      }
      state.dropped += core.pushBounded(state.pending, fresh, core.FOLLOW_CAP);
    }
  });
  child.stderr.on('data', () => {});
  child.on('error', () => {
    children.delete(child);
    if (follow === state) { clearInterval(state.timer); follow = null;
      if (win && !win.isDestroyed()) win.webContents.send('lf:follow-ended', { id: state.id }); }
  });
  child.on('close', () => {
    children.delete(child);
    if (follow === state) { clearInterval(state.timer); follow = null;
      if (win && !win.isDestroyed()) win.webContents.send('lf:follow-ended', { id: state.id }); }
  });
  // Batch forwarding: at most 4 messages/second, each capped. A dropped
  // count change is forwarded even with no entries, so discarded lines
  // are never hidden until some later batch happens to arrive.
  state.timer = setInterval(() => {
    if (state.paused || !win || win.isDestroyed()) return;
    if (!state.pending.length && state.dropped === state.droppedSent) return;
    const batch = state.pending.splice(0, 500);
    state.droppedSent = state.dropped;
    win.webContents.send('lf:follow-batch', { id: state.id, entries: batch, dropped: state.dropped, buffered: state.pending.length });
  }, 250);
  return { ok: true, query: q, id: state.id };
}

async function listLogFiles() {
  const files = [];
  for (const name of core.LOG_FILE_ALLOWLIST) {
    const p = path.join('/var/log', name);
    try {
      const lst = await fsp.lstat(p);
      let real = null;
      try { real = await fsp.realpath(p); } catch { /* broken link: listed as refused */ }
      const realOk = !!real && path.dirname(real) === '/var/log' && core.LOG_FILE_ALLOWLIST.includes(path.basename(real));
      let readable = false, targetRegular = false, targetSize = lst.size;
      try { await fsp.access(p, fs.constants.R_OK); readable = true; } catch {}
      if (real) {
        try { const st = await fsp.stat(real); targetRegular = st.isFile(); targetSize = st.size; }
        catch { /* broken link */ }
      }
      files.push({ name, size: targetSize, mtime: lst.mtimeMs, symlink: lst.isSymbolicLink(),
        regular: targetRegular, readable, allowed: realOk && targetRegular });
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
    // Stat before opening and open non-blocking without following links:
    // opening a FIFO for reading blocks until a writer appears, so an
    // allowlisted name replaced by a FIFO must be refused, not hang.
    const pre = await fsp.stat(real);
    if (!pre.isFile()) return { ok: false, error: 'Not a regular file.' };
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) |
      (fs.constants.O_NOFOLLOW || 0);
    handle = await fsp.open(real, flags);
    const stat = await handle.stat();
    if (!stat.isFile()) return { ok: false, error: 'Not a regular file.' };
    const cap = 2 * 1024 * 1024; // tail-read at most 2 MiB
    const start = Math.max(0, stat.size - cap);
    const buf = Buffer.alloc(Math.min(stat.size, cap));
    // A single read() may return fewer bytes than requested; loop to EOF
    // instead of silently presenting zero padding as the file tail.
    let filled = 0;
    while (filled < buf.length) {
      const { bytesRead } = await handle.read(buf, filled, buf.length - filled, start + filled);
      if (!bytesRead) break;
      filled += bytesRead;
    }
    let text = buf.subarray(0, filled).toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1); // drop partial first line
    const entries = core.parsePlainLog(text, core.MAX_LINES);
    return { ok: true, name: v.name, size: stat.size, tailBytes: filled,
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
  // Snapshot raw + search together: a query finishing mid-statistics must
  // not pair the new result set with the previous search text.
  const search = lastQuerySearch;
  const raw = lastRawJournal;
  const entriesSnapshot = lastEntries;
  const timeline = core.computeErrorTimeline(entriesSnapshot);
  if (lastQuerySearchMode === 'regex') {
    // Filtered set only: every entry matched the pattern by construction.
    const stats = core.computeStats(entriesSnapshot, '');
    stats.matches = stats.total;
    return { ok: true, engine: 'fallback', stats, search, searchMode: 'regex', timeline };
  }
  const parsedRaw = core.parseJournalJson(raw, core.MAX_LINES);
  const bin = scannerPath();
  if (bin && raw && parsedRaw.bad === 0) {
    const offsetMin = -new Date().getTimezoneOffset();
    const r = await run(bin, [search, String(offsetMin)],
      { timeoutMs: 15000, maxBytes: 1000000, input: raw });
    if (r.code === 0) {
      try {
        const stats = JSON.parse(r.out);
        // The helper only receives today's UTC offset, so its byHour is
        // wrong for entries from the other side of a DST change; the JS
        // local-time buckets are authoritative and cheap to recompute.
        stats.byHour = core.computeStats(parsedRaw.entries, '').byHour;
        return { ok: true, engine: 'rust', stats, search, timeline };
      } catch {}
    }
  }
  return { ok: true, engine: 'fallback',
    stats: core.computeStats(parsedRaw.entries, search), search, timeline };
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
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (['https://github.com/ARJ-CODEX', 'https://github.com/ARJ-CODEX/', 'https://arj-apps.pages.dev', 'https://arj-apps.pages.dev/', 'https://arj-donate.pages.dev', 'https://arj-donate.pages.dev/'].includes(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('will-attach-webview', e => e.preventDefault());
  win.on('closed', () => { win = null; stopFollow(); });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    // Deny every web permission except sanitized clipboard write (Copy).
    session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
      cb(permission === 'clipboard-sanitized-write'));
    await loadSettings();
    await loadUserData();
    // Only the app's own window may use this IPC surface.
    const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => {
      if (!win || event.sender !== win.webContents) throw new Error('Refused IPC from unknown sender.');
      return fn(event, ...args);
    });
    handle('lf:query', (_e, input) => journalQuery(input));
    handle('lf:cancel', () => {
      if (queryChild) { queryCancelled = true; killChildTree(queryChild, 'SIGKILL'); return { ok: true, cancelled: true }; }
      return { ok: true, cancelled: false };
    });
    handle('lf:follow-start', (_e, input) => startFollow(input));
    handle('lf:follow-pause', (_e, input) => {
      if (!follow) return { ok: false, error: 'Follow mode is not running.' };
      follow.paused = !!(input && input.paused);
      return { ok: true, id: follow.id, paused: follow.paused, buffered: follow.pending.length, dropped: follow.dropped };
    });
    handle('lf:follow-stop', () => stopFollow());
    handle('lf:boots', async () => {
      const r = await run('journalctl', ['--list-boots', '--no-pager'], { timeoutMs: 10000, maxBytes: 500000 });
      return { ok: true, boots: core.parseBoots(r.out), hint: permissionHint(r.err, 'all'),
        error: r.code !== 0 ? core.sanitizeText(r.err, 300) || 'journalctl failed.' : '' };
    });
    handle('lf:failed', async () => {
      const [sys, usr] = await Promise.all([
        run('systemctl', ['--failed', '--no-pager', '--plain', '--no-legend'], { timeoutMs: 10000, maxBytes: 500000 }),
        run('systemctl', ['--user', '--failed', '--no-pager', '--plain', '--no-legend'], { timeoutMs: 10000, maxBytes: 500000 }),
      ]);
      return { ok: true, system: core.parseFailedUnits(sys.out), user: core.parseFailedUnits(usr.out),
        systemError: sys.code !== 0 ? core.sanitizeText(sys.err, 300) || 'systemctl failed.' : '',
        userError: usr.code !== 0 ? core.sanitizeText(usr.err, 300) : '' };
    });
    handle('lf:units', async () => {
      const [sys, usr] = await Promise.all([
        run('systemctl', ['list-units', '--all', '--no-pager', '--plain', '--no-legend'], { timeoutMs: 10000, maxBytes: 2000000 }),
        run('systemctl', ['--user', 'list-units', '--all', '--no-pager', '--plain', '--no-legend'], { timeoutMs: 10000, maxBytes: 2000000 }),
      ]);
      return { ok: true, units: core.parseUnitNames(sys.out + '\n' + usr.out),
        error: sys.code !== 0 && usr.code !== 0 ? 'systemctl unavailable.' : '' };
    });
    handle('lf:files', () => listLogFiles());
    handle('lf:file-read', (_e, input) => readLogFile(input));
    handle('lf:stats', () => statistics());
    handle('lf:sysinfo', () => systemInfo());
    handle('lf:settings-get', () => settings);
    handle('lf:settings-set', async (_e, input) => {
      try { return { ok: true, settings: await saveSettings(input) }; }
      catch (e) { return { ok: false, error: 'Could not save settings: ' + String(e.message || e) }; }
    });
    handle('lf:data-get', () => userData);
    handle('lf:data-set', async (_e, input) => {
      try { return await saveUserData(input); }
      catch (e) { return { ok: false, error: 'Could not save: ' + String(e.message || e) }; }
    });
    let exportBusy = false;
    handle('lf:export', async (_e, input) => {
      if (exportBusy) return { ok: false, error: 'An export is already in progress.' };
      const kind = input && input.kind;
      if (!['txt', 'json', 'csv', 'summary'].includes(kind)) return { ok: false, error: 'Invalid export type.' };
      exportBusy = true;
      try { return await exportClaimed(kind, input); }
      finally { exportBusy = false; }
    });
    async function exportClaimed(kind, input) {
      const entries = core.validateExportEntries(input.entries);
      const exportTruncated = Array.isArray(input.entries) && input.entries.length > 20000;
      // Snapshot the summary label with the entries: a query finishing
      // while the save dialog is open must not relabel this export.
      const summaryLabel = lastQuerySearch
        ? `last query, search “${lastQuerySearch}”` : 'last query';
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: 'Export LogForge entries',
        defaultPath: kind === 'summary' ? 'logforge-incident-summary.md' : `logforge-export.${kind}`,
        filters: [{ name: kind === 'summary' ? 'Markdown' : kind.toUpperCase(),
          extensions: [kind === 'summary' ? 'md' : kind] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      const body = kind === 'txt' ? core.exportText(entries)
        : kind === 'csv' ? core.exportCsv(entries)
        : kind === 'summary' ? core.buildIncidentSummary(entries, { label: summaryLabel })
        : JSON.stringify({ app: 'LogForge', owner: 'A.R.J', exportedAt: new Date().toISOString(),
            entries: entries.map(e => ({ ...e, priorityName: core.PRIORITIES[e.priority] })) }, null, 2);
      // Atomic write: a failed export (full disk, permissions) must not
      // truncate the file the user chose to overwrite.
      const tmp = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
      try {
        await fsp.writeFile(tmp, body, { encoding: 'utf8', flag: 'wx' });
        await fsp.rename(tmp, filePath);
      } catch (e) {
        await fsp.rm(tmp, { force: true }).catch(() => {});
        return { ok: false, error: 'Could not write the export file: ' + String(e.message || e) };
      }
      return { ok: true, filePath, count: entries.length, truncated: exportTruncated };
    }
    handle('lf:open-github', async () => { try { await shell.openExternal('https://github.com/ARJ-CODEX'); return { ok: true }; } catch (e) { return { ok: false, error: String(e && e.message || e) }; } });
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
