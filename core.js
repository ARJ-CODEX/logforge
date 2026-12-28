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
  if (s.length > cap) {
    let cut = cap;
    const code = s.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut--; // never split a surrogate pair
    s = s.slice(0, cut) + ' …[truncated]';
  }
  return s;
}

// Escape a literal search string for use as a journalctl --grep pattern.
// journalctl --case-sensitive=no folds ASCII only (verified against real
// journalctl: "café" did not match "CAFÉ"), so each non-ASCII cased
// character is expanded to an alternation of its case variants, matching
// the case-insensitive semantics the UI promises and the local
// highlight/filter applies. Alternation, not a character class: PCRE
// runs in byte mode here, where [éÉ] is a byte class and false-matches.
// (*UTF) was rejected: one invalid-UTF-8 message in range makes the
// whole journalctl query fail with a UTF-8 pattern error.
const CASE_VARIANT_GROUPS = [
  'ßẞ', 'ſsS', 'KkK', 'σςΣ', 'µμΜ',
  'Ǆǅǆ', 'Ǉǈǉ', 'Ǌǋǌ', 'Ǳǲǳ',
];
function escapeGrepLiteral(search) {
  // Escape only regex metacharacters. Escaping every non-alphanumeric
  // (the old rule) turned a search for "café" into caf\é, which PCRE
  // reads as an invalid escape, so non-ASCII literal search matched
  // nothing. Unicode letters and emoji pass through as themselves.
  let out = '';
  for (const ch of String(search)) {
    if (/[.^$*+?()[\]{}|\\]/.test(ch)) { out += '\\' + ch; continue; }
    if (ch.codePointAt(0) < 128) { out += ch; continue; } // ASCII: --case-sensitive=no
    const group = CASE_VARIANT_GROUPS.find(g => g.includes(ch));
    const variants = group ? [...group]
      : [...new Set([ch, ch.toLowerCase(), ch.toUpperCase()])]
        .filter(v => [...v].length === 1);
    out += variants.length > 1 ? '(?:' + variants.join('|') + ')' : ch;
  }
  return out;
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
  const searchMode = q.searchMode === 'regex' ? 'regex' : 'literal';
  let search = '';
  if (q.search != null && String(q.search).trim() !== '') {
    // Single-line literal: fold pasted tabs/newlines to spaces so the
    // journalctl --grep argument can never contain a raw control break.
    search = sanitizeText(String(q.search).trim(), 10000).replace(/[\t\r\n]+/g, ' ');
    if (search.length > MAX_SEARCH) return { ok: false, error: 'Search text is too long.' };
    if (searchMode === 'regex') {
      const c = compileSafeRegex(search);
      if (!c.ok) return { ok: false, error: c.error };
    }
  }
  const lines = [100, 200, 500, 1000, 2000, 5000].includes(+q.lines) ? +q.lines : 1000;
  return { ok: true, query: { scope, priorityMax, unit: u.unit, range, boot, since, until,
    search, searchMode, lines, kernel: q.kernel === true } };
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
  // Regex search is filtered locally with the safe compiler; the raw pattern
  // is never handed to journalctl.
  if (query.search && query.searchMode !== 'regex') args.push('-g', escapeGrepLiteral(query.search), '--case-sensitive=no');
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
  // Iterate lines in place: split() materializes every line of a
  // multi-megabyte journal dump as a separate string up front.
  const str = String(text || '');
  let start = 0;
  while (start <= str.length) {
    const nl = str.indexOf('\n', start);
    const line = nl === -1 ? str.slice(start) : str.slice(start, nl);
    if (line.trim()) {
      if (entries.length >= cap) break;
      try { const e = parseEntry(JSON.parse(line)); if (e) entries.push(e); else bad++; }
      catch { bad++; }
    }
    if (nl === -1) break;
    start = nl + 1;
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
  // Only the last `cap` lines are kept: find where they start by
  // scanning backwards instead of splitting the whole file text.
  const str = String(text || '');
  let start = 0, pos = str.length;
  for (let k = 0; k < cap; k++) {
    const nl = str.lastIndexOf('\n', pos - 1);
    if (nl === -1) { pos = -1; break; }
    pos = nl;
  }
  if (pos >= 0) start = pos + 1;
  const tail = str.slice(start).split('\n');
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
  const topUnits = [...unitCounts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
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

// Drain complete lines from the follow stream buffer. Complete lines are
// always returned for parsing, however large the chunk: the old safety
// trim cut the buffer to its last 1 MiB before splitting, discarding
// hundreds of thousands of parseable entries and under-counting the
// dropped total by the partial line it left behind (and a single giant
// line was trimmed with dropped += 0). Only an unterminated remainder
// over the cap is discarded — counted once — and skipPartial then drops
// its continuation up to the next newline so the fragment is never
// parsed as a fresh line.
const FOLLOW_PARTIAL_CAP = 4 * 1024 * 1024;
function drainFollowBuffer(buffer, skipPartial = false, cap = FOLLOW_PARTIAL_CAP) {
  let text = String(buffer || '');
  let dropped = 0;
  if (skipPartial) {
    const nl = text.indexOf('\n');
    if (nl === -1) return { lines: [], rest: '', dropped, skipPartial: true };
    text = text.slice(nl + 1);
  }
  const parts = text.split('\n');
  let rest = parts.pop();
  let skip = false;
  if (rest.length > cap) { dropped = 1; rest = ''; skip = true; }
  return { lines: parts, rest, dropped, skipPartial: skip };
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

/* ---- Paid-feature upgrade (free): safe regex, presets, alert rules,
   CSV + incident summary, bookmarks, error-spike timeline ---- */
const MAX_PRESETS = 50, MAX_ALERT_RULES = 50, MAX_BOOKMARKS = 200;
const ALERT_GLOBAL_PER_MIN = 5;

// Conservative regex safety: bounded length, no backreferences or
// lookaround, no quantified group that itself contains a quantifier or an
// alternation (the classic catastrophic-backtracking shapes), and at most
// two unbounded wildcards. Input text is already capped (MAX_MESSAGE).

// Adjacent unbounded quantifiers with no required literal between them
// (a*a*b, \s+.*) backtrack polynomially on long log lines; reject them.
// Quantifiers separated by a literal (error.*timeout, \d+\.\d+) stay legal.
function hasAdjacentQuantifiers(p) {
  // Tokenize properly (escapes, classes, groups) so the atom each
  // quantifier applies to and the separator between quantifiers are
  // known exactly. The previous scan skipped separators containing a
  // group or alternation and did not decode escapes, so
  // a+(a)a+(a)a+(a)b, a+(a|b)a+(a|b)b, a+\u0061a+b and
  // \u0061+(a)\u0061+b all hung for minutes on one long line.
  const quants = [];
  const groupStack = [];
  let lastAtom = -1, prevQuant = false;
  const escapeLen = i => {
    const c = p[i + 1] || '';
    if (c === 'u' && /^[0-9a-fA-F]{4}/.test(p.slice(i + 2))) return 6;
    if (c === 'x' && /^[0-9a-fA-F]{2}/.test(p.slice(i + 2))) return 4;
    if (c === 'c' && /[a-zA-Z]/.test(p[i + 2] || '')) return 3;
    if (c === 'k' && p[i + 2] === '<') {
      const e = p.indexOf('>', i + 3); if (e > 0) return e - i + 1;
    }
    if (/[0-7]/.test(c)) {
      let n = 1; while (n < 3 && /[0-7]/.test(p[i + 1 + n] || '')) n++;
      return 1 + n;
    }
    return 2;
  };
  for (let i = 0; i < p.length;) {
    const ch = p[i];
    if (ch === '\\') { lastAtom = i; i += escapeLen(i); prevQuant = false; continue; }
    if (ch === '[') {
      lastAtom = i; i++;
      if (p[i] === '^') i++;
      if (p[i] === ']') i++;
      while (i < p.length && p[i] !== ']') i += p[i] === '\\' ? escapeLen(i) : 1;
      i++; prevQuant = false; continue;
    }
    if (ch === '(') {
      groupStack.push(i); i++;
      if (p[i] === '?') {
        if (':=!'.includes(p[i + 1] || '')) i += 2;
        else if (p[i + 1] === '<' && '=!'.includes(p[i + 2] || '')) i += 3;
        else if (p[i + 1] === '<') {
          const e = p.indexOf('>', i + 2); if (e > 0) i = e + 1;
        } else {
          let j = i + 1;
          while (j < p.length && /[a-z-]/i.test(p[j])) j++;
          if (p[j] === ':') i = j + 1;
        }
      }
      prevQuant = false; continue;
    }
    if (ch === ')') {
      lastAtom = groupStack.length ? groupStack.pop() : i;
      i++; prevQuant = false; continue;
    }
    if (ch === '*' || ch === '+') {
      quants.push({ start: i, end: i + 1, atom: lastAtom, depth: groupStack.length });
      i++; prevQuant = true; continue;
    }
    if (ch === '?') {
      if (prevQuant || lastAtom < 0) { i++; continue; } // lazy marker
      quants.push({ start: i, end: i + 1, atom: lastAtom, depth: groupStack.length });
      i++; prevQuant = true; continue;
    }
    if (ch === '{') {
      const m = p.slice(i).match(/^\{(\d+),(\d*)\}/);
      if (m) {
        // Any variable-length bound counts: six adjacent {0,20}
        // segments backtrack for seconds on one long line even though
        // each bound is small.
        if (m[2] === '' || +m[2] > +m[1])
          quants.push({ start: i, end: i + m[0].length, atom: lastAtom, depth: groupStack.length });
        i += m[0].length; prevQuant = true; continue;
      }
      const f = p.slice(i).match(/^\{\d+\}/);
      if (f) { i += f[0].length; prevQuant = true; continue; }
      lastAtom = i; i++; prevQuant = false; continue;
    }
    if (ch === '|' || ch === '^' || ch === '$') {
      i++; prevQuant = false; continue;
    }
    lastAtom = i; i++; prevQuant = false;
  }
  if (quants.length > 6) return true;
  const atomMatches = (atom, ch) => {
    if (ch == null) return true; // wildcard/class token matches anything
    try { return new RegExp('^(?:' + atom + ')$', 'i').test(ch); }
    catch { return true; }
  };
  // Separator branches: split on alternation inside groups, decode
  // escapes to the literal character they match, and mark
  // wildcard/class/escape-class tokens as null (matches anything).
  // A top-level '|' means the quantifiers sit in different
  // alternatives, not in sequence, so that pair is safe.
  const separatorBranches = (middle, prevDepth = 0) => {
    // The fragment starts right after the previous quantifier, which may
    // sit inside a group branch: in (a+|aa)a+b the text between the
    // quantifiers is "|aa)", but the branch that was taken ends at the
    // group close, so the real separator is empty and the quantifiers
    // are adjacent (that pattern froze for >10s on one long line; the
    // old scan saw the '|' and called the pair safe). Skip alternatives
    // of the enclosing group up to its close; if the fragment ends
    // inside an alternative, the next quantifier is in that other
    // branch and the pair is not sequential at all.
    let frag = '', relDepth = 0, enclosing = prevDepth;
    for (let i = 0; i < middle.length;) {
      const ch = middle[i];
      if (ch === '\\') { frag += middle.slice(i, i + 2); i += 2; continue; }
      if (ch === '[') {
        let j = i + 1;
        if (middle[j] === '^') j++;
        if (middle[j] === ']') j++;
        while (j < middle.length && middle[j] !== ']') j += middle[j] === '\\' ? 2 : 1;
        frag += middle.slice(i, j + 1); i = j + 1; continue;
      }
      if (ch === '(') { relDepth++; frag += ch; i++; continue; }
      if (ch === ')') {
        if (relDepth > 0) { relDepth--; frag += ch; }
        else if (enclosing > 0) enclosing--; // close of enclosing group
        i++; continue;
      }
      if (ch === '|' && relDepth === 0) {
        if (enclosing === 0) return null; // different top-level alternatives
        // Skip this alternative of the enclosing group.
        let nest = 0, closed = false;
        i++;
        while (i < middle.length) {
          const c = middle[i];
          if (c === '\\') { i += 2; continue; }
          if (c === '[') {
            i++;
            if (middle[i] === '^') i++;
            if (middle[i] === ']') i++;
            while (i < middle.length && middle[i] !== ']') i += middle[i] === '\\' ? 2 : 1;
            i++; continue;
          }
          if (c === '(') nest++;
          else if (c === ')') {
            if (nest === 0) { closed = true; i++; break; }
            nest--;
          }
          i++;
        }
        if (!closed) return null; // next quantifier in the other branch
        enclosing--;
        continue;
      }
      frag += ch; i++;
    }
    middle = frag;
    const branches = [[]];
    let depth = 0;
    for (let i = 0; i < middle.length;) {
      const ch = middle[i];
      const cur = branches[branches.length - 1];
      if (ch === '\\') {
        const c = middle[i + 1] || '';
        const len = (() => {
          if (c === 'u' && /^[0-9a-fA-F]{4}/.test(middle.slice(i + 2))) return 6;
          if (c === 'x' && /^[0-9a-fA-F]{2}/.test(middle.slice(i + 2))) return 4;
          if (c === 'c' && /[a-zA-Z]/.test(middle[i + 2] || '')) return 3;
          if (/[0-7]/.test(c)) {
            let n = 1;
            while (n < 3 && /[0-7]/.test(middle[i + 1 + n] || '')) n++;
            return 1 + n;
          }
          return 2;
        })();
        const raw = middle.slice(i, i + len);
        if (/^\\[dDwWsSbB]$/.test(raw)) cur.push(null);
        else if (len === 6) cur.push(String.fromCharCode(parseInt(raw.slice(2), 16)));
        else if (len === 4) cur.push(String.fromCharCode(parseInt(raw.slice(2), 16)));
        else if (len === 3 && c === 'c')
          cur.push(String.fromCharCode(middle.charCodeAt(i + 2) % 32));
        else if (/^\\[0-7]+$/.test(raw))
          cur.push(String.fromCharCode(parseInt(raw.slice(1), 8) & 0xff));
        else cur.push({ n: '\n', r: '\r', t: '\t', f: '\f', v: '\v' }[c] || c);
        i += len; continue;
      }
      if (ch === '[') {
        cur.push(null); i++;
        if (middle[i] === '^') i++;
        if (middle[i] === ']') i++;
        while (i < middle.length && middle[i] !== ']')
          i += middle[i] === '\\' ? 2 : 1;
        i++; continue;
      }
      if (ch === '(') {
        depth++; i++;
        if (middle[i] === '?') {
          if (':=!'.includes(middle[i + 1] || '')) i += 2;
          else if (middle[i + 1] === '<' && '=!'.includes(middle[i + 2] || '')) i += 3;
          else if (middle[i + 1] === '<') {
            const e = middle.indexOf('>', i + 2); if (e > 0) i = e + 1;
          } else {
            let j = i + 1;
            while (j < middle.length && /[a-z-]/i.test(middle[j])) j++;
            if (middle[j] === ':') i = j + 1;
          }
        }
        continue;
      }
      if (ch === ')') { depth = Math.max(0, depth - 1); i++; continue; }
      if (ch === '|') {
        if (depth === 0) return null; // different alternatives
        branches.push([]); i++; continue;
      }
      if (ch === '^' || ch === '$') { i++; continue; }
      if (ch === '.') { cur.push(null); i++; continue; }
      if (ch === '{') {
        const m = middle.slice(i).match(/^\{\d+(,\d*)?\}/);
        if (m) { i += m[0].length; continue; }
      }
      if (ch === '?' || ch === '*' || ch === '+') { i++; continue; }
      cur.push(ch); i++;
    }
    return branches;
  };
  for (let k = 1; k < quants.length; k++) {
    const prev = quants[k - 1], next = quants[k];
    if (next.atom < prev.end) continue; // nested: group check covers it
    const middle = p.slice(prev.end, next.atom).replace(/^\?/, '');
    const branches = separatorBranches(middle, prev.depth || 0);
    if (branches === null) continue;
    const prevAtom = p.slice(prev.atom, prev.start);
    const nextAtom = p.slice(next.atom, next.start);
    for (const branch of branches) {
      if (!branch.length) return true;
      // A separator the neighbouring atom can also match does not stop
      // backtracking: \w{0,20}a\w{0,20}a... took seconds on one long
      // line. Separators outside the atom alphabet (\d+\.\d+,
      // [a-z]+@[a-z]+, a+(b|c)d+) stay legal.
      if (atomMatches(prevAtom, branch[0]) ||
          atomMatches(nextAtom, branch[branch.length - 1])) return true;
      // A multi-character group atom can also match the whole separator
      // branch, so the separator does not separate at all:
      // (?:ab)+ab(?:ab)+ab(?:ab)+c hung >3s on an 'ab'-repeated line
      // because atomMatches only tested single characters.
      if (branch.every(t => t != null)) {
        const joined = branch.join('');
        const atomPlus = atom => {
          try { return new RegExp('^(?:' + atom + ')+$', 'i').test(joined); }
          catch { return true; }
        };
        if (atomPlus(prevAtom) || atomPlus(nextAtom)) return true;
      }
    }
  }
  return false;
}
function hasUnsafeQuantifiedGroup(p) {
  const stack = [{ quant: false, alt: false }];
  let inClass = false;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '\\') { i++; continue; }
    if (inClass) { if (ch === ']') inClass = false; continue; }
    if (ch === '[') { inClass = true; continue; }
    if (ch === '(') {
      stack.push({ quant: false, alt: false });
      // Skip group prefixes (?: (?= (?! (?<= (?<! (?<name> (?flags: so
      // their '?' is not mistaken for a quantifier inside the group.
      if (p[i + 1] === '?') {
        if (':=!'.includes(p[i + 2] || '')) i += 2;
        else if (p[i + 2] === '<' && (p[i + 3] === '=' || p[i + 3] === '!')) i += 3;
        else if (p[i + 2] === '<') { const end = p.indexOf('>', i + 3); if (end > 0) i = end; }
        else { let j = i + 2; while (j < p.length && /[a-z-]/i.test(p[j])) j++; if (p[j] === ':') i = j; }
      }
      continue;
    }
    if (ch === ')') {
      if (stack.length === 1) continue; // unbalanced: RegExp rejects it later
      const group = stack.pop();
      const parent = stack[stack.length - 1];
      parent.quant = parent.quant || group.quant;
      parent.alt = parent.alt || group.alt;
      const next = p[i + 1] || '';
      const quantified = next === '*' || next === '+' ||
        (next === '{' && /^\{\d+(,\d*)?\}/.test(p.slice(i + 1)));
      if (quantified && (group.quant || group.alt)) return true;
      if (quantified) parent.quant = true;
      continue;
    }
    if (ch === '|') { stack[stack.length - 1].alt = true; continue; }
    if (ch === '*' || ch === '+' || ch === '?') {
      stack[stack.length - 1].quant = true; continue;
    }
    if (ch === '{' && /^\{\d+(,\d*)?\}/.test(p.slice(i))) {
      stack[stack.length - 1].quant = true;
    }
  }
  return false;
}
// Count unbounded wildcards and their equivalents (.*, .+, .{n,},
// [\s\S]*, negated classes). Two of them separated by a literal that
// also matches the wildcard (a.*a.*b, a.*b.*c) backtrack for seconds on
// one maximum-length log line, and a single regex test cannot be
// interrupted by the scan time budget, so at most one is allowed.
function countUnboundedWildcards(p) {
  let count = 0, inClass = false, classStart = -1;
  const unboundedAt = i => {
    const ch = p[i] || '';
    if (ch === '*' || ch === '+') return true;
    if (ch === '?') return true;
    if (ch === '{') {
      const m = p.slice(i).match(/^\{(\d+),(\d*)\}/);
      // .{0,20}a.{0,20}a.{0,20}a.{0,20}b took 2.6s on one 4000-char
      // line: a variable bound is still a wildcard segment.
      return !!m && (m[2] === '' || +m[2] > +m[1]);
    }
    return false;
  };
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '\\') { i++; continue; }
    if (inClass) {
      if (ch === ']') {
        inClass = false;
        const body = p.slice(classStart + 1, i);
        const broad = body.startsWith('^') || /\\s\\S|\\S\\s|\\d\\D|\\D\\d|\\w\\W|\\W\\w/.test(body);
        if (broad && unboundedAt(i + 1)) count++;
      }
      continue;
    }
    if (ch === '[') { inClass = true; classStart = i; continue; }
    if (ch === '.' && unboundedAt(i + 1)) count++;
  }
  return count;
}
// Repeated ambiguous alternation groups freeze even with no quantifier
// on the group: (?:a|aa) repeated 20 times + b took 12s on one
// 4000-char line (both branches match, with different lengths, so the
// engine explores every combination at every start position), and
// (a+|aa)(a+|aa)b froze outright. A group is ambiguous when two
// branches can both match at the same position (overlapping first
// atom, or a branch that can match empty). At most six such groups
// may appear, and if any branch itself contains a quantifier at most
// one: the combinations multiply across groups. Branch multiplicity
// multiplies too: six 6-branch groups (a|aa|aaa|aaaa|aaaaa|aaaaaa)
// repeated 6 times + b passed the group count yet froze ~0.3s per
// 4000-char line (6^6 combinations per start position), so the
// product of ambiguous branch counts is capped at 64 as well.
// Ordinary alternation with disjoint branches ((GET|POST) (200|404))
// is unaffected.
function countAmbiguousAlternations(p) {
  const groups = [];
  const stack = [null];
  let inClass = false;
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === '\\') { i++; continue; }
    if (inClass) { if (ch === ']') inClass = false; continue; }
    if (ch === '[') { inClass = true; continue; }
    if (ch === '(') {
      const g = { start: i, branches: [], branchStart: i + 1 };
      if (p[i + 1] === '?') {
        if (':=!'.includes(p[i + 2] || '')) g.branchStart = i + 3;
        else if (p[i + 2] === '<' && '=!'.includes(p[i + 3] || '')) g.branchStart = i + 4;
        else if (p[i + 2] === '<') {
          const e = p.indexOf('>', i + 3); if (e > 0) g.branchStart = e + 1;
        } else {
          let j = i + 2;
          while (j < p.length && /[a-z-]/i.test(p[j])) j++;
          if (p[j] === ':') g.branchStart = j + 1;
        }
      }
      stack.push(g); continue;
    }
    if (ch === '|' && stack.length > 1) {
      const g = stack[stack.length - 1];
      g.branches.push(p.slice(g.branchStart, i));
      g.branchStart = i + 1;
      continue;
    }
    if (ch === ')' && stack.length > 1) {
      const g = stack.pop();
      g.branches.push(p.slice(g.branchStart, i));
      if (g.branches.length > 1) groups.push(g.branches);
    }
  }
  const firstAtom = branch => {
    let b = branch.replace(/^\^/, '');
    if (!b) return { empty: true };
    let atom;
    if (b[0] === '\\') {
      const m = b.match(/^\\(?:u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|c[a-zA-Z]|.)/s);
      atom = m ? m[0] : b.slice(0, 2);
    } else if (b[0] === '[') {
      let j = 1;
      if (b[j] === '^') j++;
      if (b[j] === ']') j++;
      while (j < b.length && b[j] !== ']') j += b[j] === '\\' ? 2 : 1;
      atom = b.slice(0, j + 1);
    } else if (b[0] === '(' || b[0] === '.') return { any: true };
    else atom = b[0];
    const rest = b.slice(atom.length);
    const empty = /^[?*]/.test(rest) || /^\{0[,\}]/.test(rest);
    return { atom, empty };
  };
  const atomTest = (atom, ch) => {
    try { return new RegExp('^(?:' + atom + ')$', 'i').test(ch); }
    catch { return true; }
  };
  // Overlap must be sound, not sampled: (\w|[b]) and ([ab]|[bc])
  // overlap only on 'b', which a fixed sample set missed, so repeated
  // groups froze despite the combinations cap. When one atom denotes
  // an enumerable character set, testing every character of that set
  // against both atoms decides overlap exactly. When neither side is
  // enumerable (escape classes, negated or huge classes), assume
  // overlap unless the pair is a known disjoint escape pair:
  // over-refusal is consistent with this checker.
  const atomChars = atom => {
    const chars = new Set();
    if (atom[0] === '[') {
      let i = 1, complete = true;
      if (atom[i] === '^') { complete = false; i++; }
      if (atom[i] === ']') { chars.add(']'); i++; }
      const readChar = () => {
        if (atom[i] === '\\') {
          const e = atom[i + 1] || '';
          i += 2;
          if ('dDsSwW'.includes(e) || /[0-9]/.test(e)) { complete = false; return null; }
          if (e === 'b') return '\b';
          if (e === 'c' && /[a-zA-Z]/.test(atom[i] || '')) {
            const ch = String.fromCharCode(atom[i].toUpperCase().charCodeAt(0) ^ 64);
            i++; return ch;
          }
          if (e === 'x' && /^[0-9a-fA-F]{2}/.test(atom.slice(i))) {
            const ch = String.fromCharCode(parseInt(atom.slice(i, i + 2), 16));
            i += 2; return ch;
          }
          if (e === 'u' && /^[0-9a-fA-F]{4}/.test(atom.slice(i))) {
            const ch = String.fromCharCode(parseInt(atom.slice(i, i + 4), 16));
            i += 4; return ch;
          }
          const lit = { n: '\n', r: '\r', t: '\t', f: '\f', v: '\v' }[e];
          return lit !== undefined ? lit : e;
        }
        return atom[i++];
      };
      while (i < atom.length - 1) {
        const lo = readChar();
        if (lo === null) continue;
        if (atom[i] === '-' && i < atom.length - 2) {
          i++;
          const hi = readChar();
          if (hi === null) { chars.add(lo); continue; }
          const loCp = lo.codePointAt(0), hiCp = hi.codePointAt(0);
          if (hiCp - loCp > 1024 || hiCp < loCp) {
            complete = false; chars.add(lo); chars.add(hi);
          } else for (let cp = loCp; cp <= hiCp; cp++) chars.add(String.fromCodePoint(cp));
        } else chars.add(lo);
      }
      return { chars, complete };
    }
    if (atom[0] === '\\') {
      const e = atom[1] || '';
      if ('dDsSwW'.includes(e) || /[0-9]/.test(e)) return { chars, complete: false };
      if (e === 'u' && atom.length === 6)
        return { chars: new Set([String.fromCharCode(parseInt(atom.slice(2), 16))]), complete: true };
      if (e === 'x' && atom.length === 4)
        return { chars: new Set([String.fromCharCode(parseInt(atom.slice(2), 16))]), complete: true };
      if (e === 'c' && atom.length === 3)
        return { chars: new Set([String.fromCharCode(atom[2].toUpperCase().charCodeAt(0) ^ 64)]), complete: true };
      const lit = { n: '\n', r: '\r', t: '\t', f: '\f', v: '\v' }[e];
      return { chars: new Set([lit !== undefined ? lit : e]), complete: true };
    }
    return { chars: new Set([atom]), complete: true };
  };
  const overlaps = (a, b) => {
    if (a.empty || b.empty || a.any || b.any) return true;
    if (['\\b', '\\B', '^', '$'].includes(a.atom) ||
        ['\\b', '\\B', '^', '$'].includes(b.atom)) return true;
    const ca = atomChars(a.atom), cb = atomChars(b.atom);
    if (!ca.complete && !cb.complete) {
      const disjoint = ['Dd', 'DW', 'ds', 'Ss', 'sw', 'Ww'];
      const pair = [a.atom, b.atom]
        .map(x => x[0] === '\\' ? x[1] : '').sort().join('');
      return !disjoint.includes(pair);
    }
    const candidates = new Set([...ca.chars, ...cb.chars, ...'aAzZ09_ \t!@#éß']);
    for (const ch of candidates)
      if (atomTest(a.atom, ch) && atomTest(b.atom, ch)) return true;
    return false;
  };
  const branchQuantified = branch => {
    let cls = false;
    for (let i = 0; i < branch.length; i++) {
      const ch = branch[i];
      if (ch === '\\') { i++; continue; }
      if (cls) { if (ch === ']') cls = false; continue; }
      if (ch === '[') { cls = true; continue; }
      if (ch === '*' || ch === '+' || ch === '?') return true;
      if (ch === '{' && /^\{\d+(,\d*)?\}/.test(branch.slice(i))) return true;
    }
    return false;
  };
  let count = 0, quantified = false, combinations = 1;
  for (const branches of groups) {
    const infos = branches.map(firstAtom);
    let ambiguous = false;
    for (let i = 0; i < infos.length && !ambiguous; i++)
      for (let j = i + 1; j < infos.length; j++)
        if (overlaps(infos[i], infos[j])) { ambiguous = true; break; }
    if (!ambiguous) continue;
    count++;
    // Only branches that overlap another branch multiply the search;
    // disjoint branches in the same group are tried once each.
    let multiplicity = 0;
    for (let i = 0; i < infos.length; i++)
      if (infos.some((info, j) => j !== i && overlaps(infos[i], info))) multiplicity++;
    combinations = Math.min(combinations * Math.max(multiplicity, 2), 65);
    if (branches.some(branchQuantified)) quantified = true;
  }
  return { count, quantified, combinations };
}
function compileSafeRegex(pattern) {
  const p = String(pattern == null ? '' : pattern);
  if (!p) return { ok: false, error: 'Enter a regular expression.' };
  if (p.length > MAX_SEARCH) return { ok: false, error: 'Regular expression is too long.' };
  if (/[\x00-\x1f\x7f]/.test(p)) return { ok: false, error: 'Regular expression contains control characters.' };
  if (/\\[1-9]/.test(p) || /\\k</.test(p)) return { ok: false, error: 'Backreferences are not allowed in LogForge regex search.' };
  if (/\(\?<?[=!]/.test(p)) return { ok: false, error: 'Lookahead/lookbehind are not allowed in LogForge regex search.' };
  if (hasUnsafeQuantifiedGroup(p))
    return { ok: false, error: 'A quantified group containing a quantifier or alternation is not allowed (catastrophic backtracking risk).' };
  if (hasAdjacentQuantifiers(p))
    return { ok: false, error: 'Adjacent variable-length quantifiers, or quantifiers separated only by text they can also match, are not allowed (backtracking risk), e.g. error.*timeout.' };
  const amb = countAmbiguousAlternations(p);
  if (amb.count > 6 || amb.combinations > 64 || (amb.quantified && amb.count > 1))
    return { ok: false, error: 'Repeated ambiguous alternation groups (e.g. (a|aa)(a|aa)...) are not allowed (backtracking risk). Narrow the pattern.' };
  if (countUnboundedWildcards(p) > 1)
    return { ok: false, error: 'At most one variable-length wildcard (.* / .+ / .{0,20}) is allowed; two can hang on long log lines. Narrow the pattern, e.g. error.*timeout.' };
  try { return { ok: true, regex: new RegExp(p, 'i') }; }
  catch (e) { return { ok: false, error: 'Invalid regular expression: ' + e.message }; }
}
function entryMatchesSearch(e, search, searchMode, compiled) {
  if (!search) return true;
  const hay = (e.message || '') + ' ' + (e.unit || '');
  if (searchMode === 'regex') {
    const re = compiled || (compileSafeRegex(search).regex);
    return re ? re.test(hay) : false;
  }
  return hay.toLowerCase().includes(String(search).toLowerCase());
}
function filterBySearch(entries, search, searchMode) {
  return filterBySearchTimed(entries, search, searchMode, Infinity).entries;
}
// Time-budgeted variant: even a safety-checked pattern can be slow on many
// maximum-length lines, so scanning stops at the budget and says so instead
// of hanging the query. scanned < entries.length means results are partial.
function filterBySearchTimed(entries, search, searchMode, budgetMs = 2500) {
  if (!search) return { entries: entries.slice(), scanned: entries.length, timedOut: false };
  let compiled = null;
  if (searchMode === 'regex') {
    const c = compileSafeRegex(search);
    if (!c.ok) return { entries: [], scanned: 0, timedOut: false };
    compiled = c.regex;
  }
  const out = [];
  const deadline = Date.now() + budgetMs;
  let scanned = 0;
  for (const e of entries) {
    if ((scanned & 63) === 0 && scanned > 0 && Date.now() > deadline)
      return { entries: out, scanned, timedOut: true };
    scanned++;
    if (entryMatchesSearch(e, search, searchMode, compiled)) out.push(e);
  }
  return { entries: out, scanned, timedOut: false };
}
// Match ranges for highlighting. Zero-length regex matches highlight
// nothing and are skipped (the renderer used to re-append the text
// before each zero-length match, duplicating the line: 'x*' on 'abc'
// rendered 'aababc'). Literal matching maps lowercased offsets back to
// original offsets, because lowercasing can change length ('İ' -> 'i̇'):
// naive indexOf on the lowercased text returned ranges past the end of
// the original and marked the wrong characters.
function findMatchRanges(text, search, searchMode, cap = 50) {
  const ranges = [];
  if (!search || !text) return ranges;
  if (searchMode === 'regex') {
    const c = compileSafeRegex(search);
    if (!c.ok) return ranges;
    const re = new RegExp(c.regex.source, 'gi');
    let m;
    while (ranges.length < cap && (m = re.exec(text)) !== null) {
      if (m[0].length) ranges.push([m.index, m.index + m[0].length]);
      else re.lastIndex++;
      if (re.lastIndex > text.length) break;
    }
    return ranges;
  }
  const needle = String(search).toLowerCase();
  if (!needle) return ranges;
  // Build the lowercased haystack code point by code point, remembering
  // which original span each lowercased code unit came from.
  let hay = '';
  const originStart = [], originEnd = [];
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    const lower = ch.toLowerCase();
    for (let k = 0; k < lower.length; k++) {
      originStart.push(i); originEnd.push(i + ch.length);
    }
    hay += lower;
    i += ch.length;
  }
  let from = 0;
  while (ranges.length < cap) {
    const j = hay.indexOf(needle, from);
    if (j < 0) break;
    const range = [originStart[j], originEnd[j + needle.length - 1]];
    const last = ranges[ranges.length - 1];
    if (!last || range[0] >= last[1]) ranges.push(range);
    from = j + needle.length;
  }
  return ranges;
}

const cleanId = (v, fallback) =>
  (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)) ? v : fallback;
const cleanName = v => {
  const s = sanitizeText(String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' '), 10000).trim();
  return s.length > 60 ? s.slice(0, 60).trim() : s;
};

function validatePreset(input, index = 0) {
  const q = input && typeof input === 'object' ? input : {};
  const name = cleanName(q.name);
  if (!name) return { ok: false, error: 'A preset needs a name.' };
  const v = validateQuery({ ...q, range: q.range === 'custom' ? 'all' : q.range });
  if (!v.ok) return { ok: false, error: `Preset “${name}”: ${v.error}` };
  const query = v.query;
  query.range = ['boot', 'hour', 'today', 'all', 'custom'].includes(q.range) ? q.range : 'boot';
  query.since = query.range === 'custom' && Number.isFinite(+q.since) && +q.since > 0 ? +q.since : null;
  query.until = query.range === 'custom' && Number.isFinite(+q.until) && +q.until > 0 ? +q.until : null;
  if (query.range === 'custom' && (!query.since || !query.until || query.until <= query.since))
    return { ok: false, error: `Preset “${name}” has an invalid custom range.` };
  return { ok: true, preset: { id: cleanId(q.id, 'preset-' + index), name, ...query } };
}

function validateAlertRule(input, index = 0) {
  const r = input && typeof input === 'object' ? input : {};
  const name = cleanName(r.name);
  if (!name) return { ok: false, error: 'An alert rule needs a name.' };
  const pattern = sanitizeText(String(r.pattern == null ? '' : r.pattern).replace(/[\t\r\n]+/g, ' '), 10000).trim();
  if (!pattern) return { ok: false, error: `Alert rule “${name}” needs a pattern.` };
  if (pattern.length > MAX_SEARCH) return { ok: false, error: `Alert rule “${name}” pattern is too long.` };
  const mode = r.mode === 'regex' ? 'regex' : 'literal';
  if (mode === 'regex') {
    const c = compileSafeRegex(pattern);
    if (!c.ok) return { ok: false, error: `Alert rule “${name}”: ${c.error}` };
  }
  let priorityMax = null;
  if (r.priorityMax != null && r.priorityMax !== '') {
    priorityMax = Number(r.priorityMax);
    if (!Number.isInteger(priorityMax) || priorityMax < 0 || priorityMax > 7)
      return { ok: false, error: `Alert rule “${name}” priority must be 0-7.` };
  }
  const unit = sanitizeText(String(r.unit || '').replace(/[\t\r\n]+/g, ' '), 128).trim();
  const cooldownSec = [0, 10, 30, 60, 300, 900, 3600].includes(+r.cooldownSec) ? +r.cooldownSec : 60;
  return { ok: true, rule: { id: cleanId(r.id, 'rule-' + index), name, pattern, mode,
    priorityMax, unit, cooldownSec, enabled: r.enabled !== false } };
}

// Rate-limited alert evaluation. state = { lastByRule: Map, recent: [ms] }
// mutated in place. Per-rule cooldown plus a global cap per minute;
// suppressed matches are counted, never silently dropped.
function evaluateAlertRules(entries, rules, state, now = Date.now(), budgetMs = 1000) {
  const alerts = [];
  let suppressed = 0, unevaluated = 0;
  const enabled = (Array.isArray(rules) ? rules : []).filter(r => r && r.enabled !== false);
  if (!enabled.length) return { alerts, suppressed, unevaluated };
  const compiled = enabled.map(r => {
    if (!r.pattern) return null;
    return r.mode === 'regex' ? (compileSafeRegex(r.pattern).regex || null) : null;
  });
  state.recent = (state.recent || []).filter(t => now - t < 60000);
  const deadline = Date.now() + budgetMs;
  let seen = 0;
  for (const e of entries) {
    if ((seen++ & 63) === 0 && seen > 1 && Date.now() > deadline) {
      unevaluated += entries.length - seen + 1;
      break;
    }
    for (let i = 0; i < enabled.length; i++) {
      const r = enabled[i];
      if (r.priorityMax != null && e.priority > r.priorityMax) continue;
      if (r.unit && !(e.unit || '').toLowerCase().includes(r.unit.toLowerCase())) continue;
      if (!r.pattern || (r.mode === 'regex' && !compiled[i])) continue;
      if (!entryMatchesSearch(e, r.pattern, r.mode, compiled[i])) continue;
      const last = state.lastByRule.get(r.id) || 0;
      if (r.cooldownSec > 0 && now - last < r.cooldownSec * 1000) { suppressed++; continue; }
      if (state.recent.length >= ALERT_GLOBAL_PER_MIN) { suppressed++; continue; }
      state.lastByRule.set(r.id, now);
      state.recent.push(now);
      alerts.push({ ruleId: r.id, ruleName: r.name, at: e.at, priority: e.priority,
        priorityName: PRIORITIES[e.priority] || 'info', unit: e.unit || '',
        message: sanitizeText(e.message || '', 300), firedAt: now });
    }
  }
  return { alerts, suppressed, unevaluated };
}

function bookmarkKey(e) {
  const msg = String(e.message || '');
  let h1 = 0x811c9dc5, h2 = 5381;
  for (let i = 0; i < msg.length; i++) {
    const c = msg.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 33) ^ c) >>> 0;
  }
  return [e.at || 0, e.unit || '', e.pid || 0, msg.length,
    h1.toString(36), h2.toString(36)].join('|');
}
function validateBookmark(input) {
  if (!input || typeof input !== 'object') return null;
  const [e] = validateExportEntries([input]);
  if (!e || !e.message) return null;
  return { ...e, key: bookmarkKey(e), note: cleanName(input.note) };
}

// Whole user-data record (presets + alert rules + bookmarks + notify flag).
// Invalid items reject the save with a named error instead of being
// silently dropped; caps are enforced the same way.
function validateUserData(input) {
  const d = input && typeof input === 'object' ? input : {};
  if (d.presets != null && !Array.isArray(d.presets))
    return { ok: false, error: 'Saved presets are not a list.' };
  if (d.alertRules != null && !Array.isArray(d.alertRules))
    return { ok: false, error: 'Saved alert rules are not a list.' };
  if (d.bookmarks != null && !Array.isArray(d.bookmarks))
    return { ok: false, error: 'Saved bookmarks are not a list.' };
  const rawPresets = Array.isArray(d.presets) ? d.presets : [];
  const rawRules = Array.isArray(d.alertRules) ? d.alertRules : [];
  const rawBookmarks = Array.isArray(d.bookmarks) ? d.bookmarks : [];
  if (rawPresets.length > MAX_PRESETS) return { ok: false, error: `At most ${MAX_PRESETS} saved presets.` };
  if (rawRules.length > MAX_ALERT_RULES) return { ok: false, error: `At most ${MAX_ALERT_RULES} alert rules.` };
  if (rawBookmarks.length > MAX_BOOKMARKS) return { ok: false, error: `At most ${MAX_BOOKMARKS} bookmarks.` };
  const presets = [], seenNames = new Set(), seenPresetIds = new Set();
  for (let i = 0; i < rawPresets.length; i++) {
    const v = validatePreset(rawPresets[i], i);
    if (!v.ok) return v;
    const key = v.preset.name.toLowerCase();
    if (seenNames.has(key)) return { ok: false, error: `Duplicate preset name “${v.preset.name}”.` };
    if (seenPresetIds.has(v.preset.id))
      return { ok: false, error: `Duplicate preset id “${v.preset.id}”.` };
    seenNames.add(key); seenPresetIds.add(v.preset.id); presets.push(v.preset);
  }
  const alertRules = [], seenRuleIds = new Set(), seenRuleNames = new Set();
  for (let i = 0; i < rawRules.length; i++) {
    const v = validateAlertRule(rawRules[i], i);
    if (!v.ok) return v;
    if (seenRuleIds.has(v.rule.id))
      return { ok: false, error: `Duplicate alert rule id “${v.rule.id}”.` };
    // Duplicate names make alert history and notifications ambiguous:
    // two rules called the same thing cannot be told apart.
    if (seenRuleNames.has(v.rule.name.toLowerCase()))
      return { ok: false, error: `Duplicate alert rule name “${v.rule.name}”.` };
    seenRuleIds.add(v.rule.id);
    seenRuleNames.add(v.rule.name.toLowerCase());
    alertRules.push(v.rule);
  }
  const bookmarks = [], seenKeys = new Set();
  for (const b of rawBookmarks) {
    const v = validateBookmark(b);
    if (!v) return { ok: false, error: 'A saved bookmark is invalid (empty message).' };
    if (!seenKeys.has(v.key)) { seenKeys.add(v.key); bookmarks.push(v); }
  }
  return { ok: true, data: { presets, alertRules, bookmarks,
    notifyAlerts: d.notifyAlerts !== false } };
}
const emptyUserData = () => ({ presets: [], alertRules: [], bookmarks: [], notifyAlerts: true });
// Load-path salvage: one invalid stored item (e.g. a regex rule that a
// newer safety check now refuses) must not wipe every preset, rule and
// bookmark. Valid items are kept; dropped ones are counted so the caller
// can back up the original file before anything overwrites it.
function salvageUserData(input) {
  const d = input && typeof input === 'object' ? input : {};
  let dropped = 0;
  const presets = [], seenNames = new Set(), seenPresetIds = new Set();
  for (const [i, raw] of (Array.isArray(d.presets) ? d.presets : []).entries()) {
    const v = validatePreset(raw, i);
    if (!v.ok || presets.length >= MAX_PRESETS ||
        seenNames.has(v.preset.name.toLowerCase()) || seenPresetIds.has(v.preset.id)) { dropped++; continue; }
    seenNames.add(v.preset.name.toLowerCase()); seenPresetIds.add(v.preset.id);
    presets.push(v.preset);
  }
  const alertRules = [], seenRuleIds = new Set(), seenRuleNames = new Set();
  for (const [i, raw] of (Array.isArray(d.alertRules) ? d.alertRules : []).entries()) {
    const v = validateAlertRule(raw, i);
    if (!v.ok || alertRules.length >= MAX_ALERT_RULES || seenRuleIds.has(v.rule.id) ||
        seenRuleNames.has(v.rule.name.toLowerCase())) { dropped++; continue; }
    seenRuleIds.add(v.rule.id);
    seenRuleNames.add(v.rule.name.toLowerCase());
    alertRules.push(v.rule);
  }
  const bookmarks = [], seenKeys = new Set();
  for (const raw of (Array.isArray(d.bookmarks) ? d.bookmarks : [])) {
    const v = validateBookmark(raw);
    if (!v || bookmarks.length >= MAX_BOOKMARKS) { dropped++; continue; }
    if (!seenKeys.has(v.key)) { seenKeys.add(v.key); bookmarks.push(v); }
  }
  if (d.presets != null && !Array.isArray(d.presets)) dropped++;
  if (d.alertRules != null && !Array.isArray(d.alertRules)) dropped++;
  if (d.bookmarks != null && !Array.isArray(d.bookmarks)) dropped++;
  return { data: { presets, alertRules, bookmarks,
    notifyAlerts: d.notifyAlerts !== false }, dropped };
}

function csvCell(value) {
  let s = String(value == null ? '' : value);
  // Spreadsheet formula-injection guard for untrusted log text.
  if (/^\s*[=+\-@|]/.test(s) || /^[\t\r]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function exportCsv(entries) {
  const rows = ['timestamp_iso,priority,priority_name,unit,pid,message'];
  for (const e of entries.slice(0, 20000)) {
    rows.push([
      e.at ? new Date(e.at).toISOString() : '',
      e.priority, PRIORITIES[e.priority] || 'info', e.unit || '',
      e.pid || '', e.message || '',
    ].map(csvCell).join(','));
  }
  return rows.join('\r\n') + '\r\n';
}

const BUCKET_STEPS = [1000, 5000, 15000, 30000, 60000, 300000, 900000, 3600000, 21600000, 86400000];
function computeErrorTimeline(entries, maxBuckets = 48) {
  const timed = entries.filter(e => e.at);
  if (!timed.length) return { buckets: [], bucketMs: 0, spikes: [], threshold: 0 };
  let min = Infinity, max = -Infinity;
  for (const e of timed) { if (e.at < min) min = e.at; if (e.at > max) max = e.at; }
  const span = Math.max(1, max - min);
  let bucketMs = BUCKET_STEPS.find(step => span / step <= maxBuckets);
  if (!bucketMs) {
    // Span longer than 48 days (all-time/custom queries): keep doubling
    // the bucket instead of clamping late entries into the last bucket,
    // which fabricated an error spike at the end of the chart.
    bucketMs = BUCKET_STEPS[BUCKET_STEPS.length - 1];
    while (span / bucketMs > maxBuckets) bucketMs *= 2;
  }
  const start0 = Math.floor(min / bucketMs) * bucketMs;
  const count = Math.min(maxBuckets + 1, Math.floor((max - start0) / bucketMs) + 1);
  const buckets = Array.from({ length: count }, (_, i) => ({
    start: start0 + i * bucketMs, end: start0 + (i + 1) * bucketMs, total: 0, errors: 0 }));
  for (const e of timed) {
    const idx = Math.min(count - 1, Math.floor((e.at - start0) / bucketMs));
    buckets[idx].total++;
    if (e.priority <= 3) buckets[idx].errors++;
  }
  const errCounts = buckets.map(b => b.errors);
  const mean = errCounts.reduce((a, b) => a + b, 0) / errCounts.length;
  const sd = Math.sqrt(errCounts.reduce((a, b) => a + (b - mean) ** 2, 0) / errCounts.length);
  const threshold = Math.max(5, Math.ceil(mean + 2 * sd));
  const spikes = buckets.filter(b => b.errors >= threshold && b.errors > mean)
    .map(b => ({ start: b.start, end: b.end, errors: b.errors, total: b.total }));
  return { buckets, bucketMs, spikes, threshold };
}

function normalizeMessage(m) {
  return String(m || '').replace(/\b[0-9a-f]{8,}\b/gi, '#').replace(/\d+/g, '#').slice(0, 160);
}
function buildIncidentSummary(entries, { generatedAt = Date.now(), label = '' } = {}) {
  const list = entries.slice(0, 20000);
  const stats = computeStats(list, '');
  const timed = list.filter(e => e.at);
  const errors = list.filter(e => e.priority <= 3);
  const warnings = list.filter(e => e.priority === 4);
  const repeated = new Map();
  for (const e of list) {
    const k = normalizeMessage(e.message);
    if (k) repeated.set(k, (repeated.get(k) || 0) + 1);
  }
  const topRepeated = [...repeated.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10).filter(([, c]) => c > 1);
  const timeline = computeErrorTimeline(list);
  const iso = ms => new Date(ms).toISOString();
  const lines = [
    '# LogForge incident summary', '',
    `- Generated: ${iso(generatedAt)}`,
  ];
  if (label) lines.push(`- Source: ${sanitizeText(label, 200)}`);
  lines.push(
    `- Entries: ${stats.total} (${errors.length} errors err-and-above, ${warnings.length} warnings)`,
    timed.length
      ? `- Window: ${iso(Math.min(...timed.map(e => e.at)))} to ${iso(Math.max(...timed.map(e => e.at)))}`
      : '- Window: no timestamps in this result set',
    '', '## By priority', '',
    ...PRIORITIES.map((n, i) => `- ${i} ${n}: ${stats.byPriority[i]}`),
    '', '## Top units', '',
    ...(stats.topUnits.length ? stats.topUnits.map(u => `- ${u.unit}: ${u.count}`) : ['- None']),
    '', '## Most repeated messages (numbers normalized)', '',
    ...(topRepeated.length ? topRepeated.map(([m, c]) => `- ${c}× ${m}`) : ['- No repeats']),
    '', '## Error spikes', '',
    ...(timeline.spikes.length
      ? timeline.spikes.map(sp => `- ${iso(sp.start)}: ${sp.errors} errors in one bucket (${sp.total} entries)`)
      : ['- No error spike above the threshold in this result set']),
    '', '## First and last error', '',
    errors.length ? `- First: ${formatEntryLine(errors[0])}` : '- No errors in this result set',
  );
  if (errors.length > 1) lines.push(`- Last: ${formatEntryLine(errors[errors.length - 1])}`);
  lines.push('', 'Generated locally by LogForge (A.R.J). Log text is sanitized plain text.', '');
  return lines.join('\n');
}

module.exports = { PRIORITIES, MAX_LINES, MAX_MESSAGE, MAX_SEARCH, FOLLOW_CAP, RENDER_PAGE,
  LOG_FILE_ALLOWLIST, clamp, sanitizeText, escapeGrepLiteral, validUnit, validateQuery,
  buildJournalArgs, fmtJournalTime, parseEntry, parseJournalJson, parseBoots,
  parseFailedUnits, parseUnitNames, validateLogFileName, parsePlainLog, guessPriority,
  filterEntries, computeStats, pushBounded, drainFollowBuffer, FOLLOW_PARTIAL_CAP,
  formatEntryLine, exportText,
  validateExportEntries, validateSettings,
  MAX_PRESETS, MAX_ALERT_RULES, MAX_BOOKMARKS, ALERT_GLOBAL_PER_MIN,
  compileSafeRegex, entryMatchesSearch, filterBySearch, filterBySearchTimed, findMatchRanges,
  validatePreset, validateAlertRule, evaluateAlertRules,
  bookmarkKey, validateBookmark, validateUserData, salvageUserData, emptyUserData,
  csvCell, exportCsv, computeErrorTimeline, normalizeMessage, buildIncidentSummary };
