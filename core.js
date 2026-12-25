'use strict';
// LogForge core logic (A.R.J). Pure and testable: validation, journal parsing,
// sanitization, statistics, export. No I/O, no shell, no network.
const PRIORITIES = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
const MAX_LINES = 5000;
const MAX_MESSAGE = 4000;
const MAX_SEARCH = 200;
const FOLLOW_CAP = 5000;
const MAX_AT = 8640000000000000; // largest representable Date epoch-ms
const RENDER_PAGE = 300;
// Only these plain-text files under /var/log may ever be opened.
const LOG_FILE_ALLOWLIST = [
  'syslog', 'auth.log', 'kern.log', 'dpkg.log', 'alternatives.log', 'boot.log',
  'cloud-init.log', 'cloud-init-output.log', 'ubuntu-advantage.log', 'apport.log',
  'fontconfig.log', 'gpu-manager.log', 'installer.log', 'syslog.1', 'auth.log.1',
  'kern.log.1', 'dpkg.log.1',
];
const UNIT_RE = /^[A-Za-z0-9][A-Za-z0-9_.@:\\-]{0,127}$/;
const BOOT_ID_RE = /^[0-9a-f]{32}$/i;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? +v : lo));

// Strip ANSI/OSC escape sequences, control chars and bidi overrides from
// untrusted log text so it can only ever render as inert plain text.
function sanitizeText(input, cap = MAX_MESSAGE) {
  let s;
  if (Array.isArray(input)) { // journal JSON encodes non-UTF8 messages as byte arrays
    s = Buffer.from(input.slice(0, (cap + 16) * 4).filter(b => Number.isInteger(b) && b >= 0 && b <= 255)).toString('utf8');
  } else if (typeof input === 'string') s = input;
  else if (input == null) s = '';
  else s = String(input);
  s = s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')        // OSC ... BEL/ST
    .replace(/\x1b\[[0-9;:]*[ -/]*[@-~]/g, '')               // CSI sequences
    .replace(/\x1b[@-Z\\-_]/g, '')                            // other ESC sequences
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')         // C0 controls (keep \t \n)
    .replace(/[\u0080-\u009f]/g, '')                          // C1 controls
    .replace(/[\u202a-\u202e\u2066-\u2069\ufeff]/g, '');      // bidi overrides / BOM
  if (s.length > cap) s = s.slice(0, cap) + ' …[truncated]';
  return s;
}

// Escape a literal search string for use as a journalctl --grep pattern.
function escapeGrepLiteral(search) {
  return String(search).replace(/[^A-Za-z0-9 ]/g, ch => '\\' + ch);
}

function validUnit(unit) {
  if (unit == null || unit === '') return { ok: true, unit: '' };
  if (typeof unit !== 'string' || !UNIT_RE.test(unit) || unit.includes('..')) {
    return { ok: false, error: 'Invalid unit name. Use letters, digits and . _ @ : - only.' };
  }
  return { ok: true, unit };
}

function validateQuery(input) {
  const q = input && typeof input === 'object' ? input : {};
  const scope = ['system', 'user', 'all'].includes(q.scope) ? q.scope : 'all';
  let priorityMax = null;
  if (q.priorityMax != null && q.priorityMax !== '') {
    priorityMax = Number(q.priorityMax);
    if (!Number.isInteger(priorityMax) || priorityMax < 0 || priorityMax > 7) {
      return { ok: false, error: 'Priority must be between emerg (0) and debug (7).' };
    }
  }
  const u = validUnit(q.unit == null ? '' : String(q.unit).trim());
  if (!u.ok) return u;
  const range = ['boot', 'hour', 'today', 'all', 'custom'].includes(q.range) ? q.range : 'boot';
  let boot = null;
  if (q.boot != null && q.boot !== '' && q.boot !== 'current') {
    if (typeof q.boot === 'string' && BOOT_ID_RE.test(q.boot)) boot = q.boot.toLowerCase();
    else if ((Number.isInteger(q.boot) || (typeof q.boot === 'string' && /^-?\d+$/.test(q.boot.trim())))
      && +q.boot <= 0 && +q.boot >= -100) boot = String(+q.boot);
    else return { ok: false, error: 'Invalid boot identifier.' };
  }
  let since = null, until = null;
  if (range === 'custom') {
    since = Number(q.since); until = Number(q.until);
    const now = Date.now();
    if (!Number.isFinite(since) || !Number.isFinite(until) || since <= 0 || until <= since) {
      return { ok: false, error: 'Custom range needs a start time before the end time.' };
    }
    if (until - since > 366 * 24 * 3600 * 1000) return { ok: false, error: 'Custom range is limited to 366 days.' };
    if (since > now + 24 * 3600 * 1000) return { ok: false, error: 'Start time is too far in the future.' };
    until = Math.min(until, now + 24 * 3600 * 1000);
  }
  let search = '';
  if (q.search != null && String(q.search).trim() !== '') {
    // Single-line literal: fold pasted tabs/newlines to spaces so the
    // journalctl --grep argument can never contain a raw control break.
    search = sanitizeText(String(q.search).trim(), 10000).replace(/[\t\r\n]+/g, ' ');
    if (search.length > MAX_SEARCH) return { ok: false, error: 'Search text is too long.' };
  }
  const lines = [100, 200, 500, 1000, 2000, 5000].includes(+q.lines) ? +q.lines : 1000;
  return { ok: true, query: { scope, priorityMax, unit: u.unit, range, boot, since, until,
    search, lines, kernel: q.kernel === true } };
}

function fmtJournalTime(epochMs) {
  const d = new Date(epochMs);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// Fixed argument array for journalctl. User input only ever lands in a
// validated value slot; there is no shell anywhere in this app.
function buildJournalArgs(query, follow = false) {
  const args = ['--no-pager', '-o', 'json'];
  if (follow) args.push('-f', '-n', '0');
  else args.push('--lines', String(clamp(query.lines, 1, MAX_LINES)));
  if (query.scope === 'user') args.push('--user');
  else if (query.scope === 'system') args.push('--system');
  if (query.kernel) args.push('-k');
  if (query.priorityMax != null) args.push('-p', `0..${query.priorityMax}`);
  if (query.unit) args.push('-u', query.unit);
  if (!follow) {
    if (query.range === 'boot') args.push('-b', query.boot || '0');
    else if (query.range === 'hour') args.push('--since', '1 hour ago');
    else if (query.range === 'today') args.push('--since', 'today');
    else if (query.range === 'custom') {
      args.push('--since', fmtJournalTime(query.since), '--until', fmtJournalTime(query.until));
    } else if (query.boot) args.push('-b', query.boot);
  }
  if (query.search) args.push('-g', escapeGrepLiteral(query.search), '--case-sensitive=no');
  return args;
}

function parseEntry(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const usec = Number(obj.__REALTIME_TIMESTAMP);
  const at = Number.isFinite(usec) && usec > 0 && usec / 1000 <= MAX_AT ? Math.floor(usec / 1000) : null;
  let priority = Number(obj.PRIORITY);
  if (!Number.isInteger(priority) || priority < 0 || priority > 7) priority = 6;
  const unit = sanitizeText(obj._SYSTEMD_UNIT || obj.UNIT || obj.SYSLOG_IDENTIFIER || obj._COMM || '', 128);
  const pid = Number(obj._PID);
  return {
    at, priority, priorityName: PRIORITIES[priority], unit,
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    message: sanitizeText(obj.MESSAGE == null ? '' : obj.MESSAGE),
  };
}

function parseJournalJson(text, cap = MAX_LINES) {
  const entries = [];
  let bad = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    if (entries.length >= cap) break;
    try { const e = parseEntry(JSON.parse(line)); if (e) entries.push(e); else bad++; }
    catch { bad++; }
  }
  return { entries, bad };
}

function parseBoots(text) {
  const boots = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.trim().match(/^(-?\d+)\s+([0-9a-f]{32})\s+(\w{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \S+)\s+(\w{3} \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \S+)$/i)
      || line.trim().match(/^(-?\d+)\s+([0-9a-f]{32})\s+(.+?)\s{2,}(.+)$/i);
    if (m) boots.push({ index: Number(m[1]), id: m[2].toLowerCase(),
      first: sanitizeText(m[3], 64), last: sanitizeText(m[4], 64) });
    if (boots.length >= 200) break;
  }
  return boots;
}

function parseFailedUnits(text) {
  const units = [];
  for (const line of String(text || '').split('\n')) {
    const t = line.trim().replace(/^●\s*/, '');
    if (!t) continue;
    const m = t.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/);
    if (!m || !UNIT_RE.test(m[1])) continue;
    units.push({ unit: m[1], load: sanitizeText(m[2], 32), active: sanitizeText(m[3], 32),
      sub: sanitizeText(m[4], 32), description: sanitizeText(m[5], 200) });
    if (units.length >= 500) break;
  }
  return units;
}

function parseUnitNames(text, cap = 2000) {
  const names = new Set();
  for (const line of String(text || '').split('\n')) {
    const name = line.trim().split(/\s+/)[0];
    if (name && UNIT_RE.test(name) && /\.(service|socket|timer|mount|target|scope|slice)$/.test(name)) names.add(name);
    if (names.size >= cap) break;
  }
  return [...names].sort();
}

function validateLogFileName(name) {
  if (typeof name !== 'string' || !LOG_FILE_ALLOWLIST.includes(name)) {
    return { ok: false, error: 'That file is not in the LogForge allowlist.' };
  }
  return { ok: true, name };
}

// Plain-text log file lines -> entries (no timestamp parsing promises).
function parsePlainLog(text, cap = MAX_LINES) {
  const lines = String(text || '').split('\n');
  const tail = lines.slice(-cap);
  return tail.filter(l => l.length > 0).map(l => {
    const priority = guessPriority(l);
    return { at: null, priority, priorityName: PRIORITIES[priority],
      unit: '', pid: null, message: sanitizeText(l) };
  });
}
function guessPriority(line) {
  const s = String(line).toLowerCase();
  if (/\b(emerg|panic|fatal)\b/.test(s)) return 0;
  if (/\b(crit|critical)\b/.test(s)) return 2;
  if (/\b(error|err|failed|failure)\b/.test(s)) return 3;
  if (/\b(warn|warning)\b/.test(s)) return 4;
  if (/\bdebug\b/.test(s)) return 7;
  return 6;
}

function filterEntries(entries, { search = '', priorityMax = null } = {}) {
  const needle = String(search || '').toLowerCase();
  return (Array.isArray(entries) ? entries : []).filter(e =>
    (priorityMax == null || e.priority <= priorityMax) &&
    (!needle || (e.message + ' ' + e.unit).toLowerCase().includes(needle)));
}

function computeStats(entries, search = '') {
  const byPriority = new Array(8).fill(0);
  const unitCounts = new Map();
  const byHour = new Array(24).fill(0);
  const needle = String(search || '').toLowerCase();
  let matches = 0, errors = 0;
  for (const e of entries) {
    if (e.priority >= 0 && e.priority <= 7) byPriority[e.priority]++;
    if (e.priority <= 3) errors++;
    if (e.unit) unitCounts.set(e.unit, (unitCounts.get(e.unit) || 0) + 1);
    if (e.at) byHour[new Date(e.at).getHours()]++;
    if (needle && (e.message + ' ' + e.unit).toLowerCase().includes(needle)) matches++;
  }
  const topUnits = [...unitCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10).map(([unit, count]) => ({ unit, count }));
  return { total: entries.length, errors, matches, byPriority, byHour, topUnits };
}

// Bounded follow buffer: push, drop oldest, report how many were dropped.
function pushBounded(buffer, items, cap = FOLLOW_CAP) {
  for (const item of items) buffer.push(item);
  let dropped = 0;
  if (buffer.length > cap) { dropped = buffer.length - cap; buffer.splice(0, dropped); }
  return dropped;
}

function formatEntryLine(e) {
  const d = e.at ? new Date(e.at) : null;
  const when = d && Number.isFinite(d.getTime()) ? d.toISOString() : '---------------------';
  const who = e.unit ? (e.pid ? `${e.unit}[${e.pid}]` : e.unit) : '-';
  return `${when} ${PRIORITIES[e.priority] || 'info'} ${who}: ${e.message}`;
}
function exportText(entries) {
  return entries.slice(0, 20000).map(formatEntryLine).join('\n') + '\n';
}
function validateExportEntries(input) {
  if (!Array.isArray(input)) return [];
  return input.slice(0, 20000).filter(e => e && typeof e === 'object').map(e => ({
    at: Number.isFinite(+e.at) && +e.at > 0 && +e.at <= MAX_AT ? +e.at : null,
    priority: Number.isInteger(+e.priority) && +e.priority >= 0 && +e.priority <= 7 ? +e.priority : 6,
    unit: sanitizeText(e.unit || '', 128),
    pid: Number.isInteger(+e.pid) && +e.pid > 0 ? +e.pid : null,
    message: sanitizeText(e.message || ''),
  }));
}

function validateSettings(input) {
  const s = input && typeof input === 'object' ? input : {};
  return {
    fontSize: [13, 14, 15, 16, 18, 20].includes(+s.fontSize) ? +s.fontSize : 14,
    wrap: s.wrap !== false,
    lines: [100, 200, 500, 1000, 2000, 5000].includes(+s.lines) ? +s.lines : 1000,
    scope: ['system', 'user', 'all'].includes(s.scope) ? s.scope : 'all',
    reducedMotion: s.reducedMotion === true,
    autoscroll: s.autoscroll !== false,
  };
}

module.exports = { PRIORITIES, MAX_LINES, MAX_MESSAGE, MAX_SEARCH, FOLLOW_CAP, RENDER_PAGE,
  LOG_FILE_ALLOWLIST, clamp, sanitizeText, escapeGrepLiteral, validUnit, validateQuery,
  buildJournalArgs, fmtJournalTime, parseEntry, parseJournalJson, parseBoots,
  parseFailedUnits, parseUnitNames, validateLogFileName, parsePlainLog, guessPriority,
  filterEntries, computeStats, pushBounded, formatEntryLine, exportText,
  validateExportEntries, validateSettings };
