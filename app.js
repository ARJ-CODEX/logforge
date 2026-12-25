'use strict';
/* LogForge renderer (A.R.J). Log content is untrusted: it is only ever
   inserted as text nodes, never as HTML. */
const $ = id => document.getElementById(id);
const PRIORITIES = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
const RENDER_PAGE = 300, FOLLOW_CAP = 5000;
const state = {
  view: 'journal', kernel: false, settings: null,
  entries: [], rendered: 0, search: '',
  followEntries: [], followRunning: false, followPaused: false, followDropped: 0, followDroppedLocal: 0,
  fileEntries: [], fileRendered: 0, detail: null, history: [],
};

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function fmtTime(at) {
  if (!at) return '—';
  const d = new Date(at), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KiB';
  return (n / 1048576).toFixed(1) + ' MiB';
}

// Append message text with <mark> around literal search matches (text nodes only).
function appendHighlighted(parent, text, search) {
  if (!search) { parent.appendChild(document.createTextNode(text)); return; }
  const hay = text.toLowerCase(), needle = search.toLowerCase();
  let i = 0;
  for (;;) {
    const j = hay.indexOf(needle, i);
    if (j < 0) { parent.appendChild(document.createTextNode(text.slice(i))); return; }
    if (j > i) parent.appendChild(document.createTextNode(text.slice(i, j)));
    parent.appendChild(el('mark', '', text.slice(j, j + needle.length)));
    i = j + needle.length;
  }
}

function entryNode(e, search) {
  const row = el('div', 'entry p' + e.priority);
  row.appendChild(el('span', 'when', fmtTime(e.at)));
  row.appendChild(el('span', 'badge', PRIORITIES[e.priority] || 'info'));
  row.appendChild(el('span', 'unit', e.unit ? (e.pid ? `${e.unit}[${e.pid}]` : e.unit) : '—'));
  const msg = el('span', 'msg');
  appendHighlighted(msg, e.message, search);
  row.appendChild(msg);
  const copy = el('button', 'copy-btn', 'Copy');
  copy.setAttribute('aria-label', 'Copy this log line');
  copy.addEventListener('click', async ev => {
    ev.stopPropagation();
    try {
      await navigator.clipboard.writeText(lineText(e));
      copy.textContent = 'Copied';
    } catch { copy.textContent = 'Copy failed'; }
    setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
  });
  row.appendChild(copy);
  row.addEventListener('click', () => openDetail(e));
  return row;
}
function lineText(e) {
  return `${e.at ? new Date(e.at).toISOString() : '-'} ${PRIORITIES[e.priority]} ${e.unit || '-'}${e.pid ? '[' + e.pid + ']' : ''}: ${e.message}`;
}

function renderEntries(reset) {
  const box = $('entries');
  if (reset) { box.textContent = ''; state.rendered = 0; }
  if (!state.entries.length) {
    box.appendChild(el('p', 'empty', 'No entries matched. Try a wider time range, a higher priority limit, or check the permission note above.'));
  }
  const frag = document.createDocumentFragment();
  const end = Math.min(state.entries.length, state.rendered + RENDER_PAGE);
  for (let i = state.rendered; i < end; i++) frag.appendChild(entryNode(state.entries[i], state.search));
  box.appendChild(frag);
  state.rendered = end;
  $('entryCount').textContent = state.entries.length
    ? `Showing ${state.rendered} of ${state.entries.length} entries (rendering is capped for smoothness)`
    : '';
  $('showMore').hidden = state.rendered >= state.entries.length;
}

function currentQuery(bootOverride) {
  const range = $('qRange').value;
  const q = {
    scope: $('qScope').value,
    priorityMax: $('qPriority').value === '' ? null : Number($('qPriority').value),
    unit: $('qUnit').value.trim(),
    range, lines: Number($('qLines').value),
    search: $('qSearch').value.trim(), kernel: state.kernel,
  };
  if (bootOverride) { q.boot = bootOverride; q.range = 'boot'; }
  if (range === 'custom') {
    q.since = $('qSince').value ? new Date($('qSince').value).getTime() : NaN;
    q.until = $('qUntil').value ? new Date($('qUntil').value).getTime() : NaN;
  }
  return q;
}

let queryRunning = false;
async function runQuery(bootOverride) {
  if (queryRunning) return; // one renderer query at a time; main also claims
  queryRunning = true;
  const q = currentQuery(bootOverride);
  $('queryBtn').disabled = true; $('cancelBtn').disabled = false;
  $('queryStatus').textContent = 'Querying journal…';
  $('queryHint').hidden = true;
  const t0 = performance.now();
  try {
    const r = await window.logForge.query(q);
    if (!r.ok) { $('queryStatus').textContent = r.error; return; }
    state.entries = r.entries; state.search = q.search;
    renderEntries(true);
    const ms = Math.round(performance.now() - t0);
    $('queryStatus').textContent = (r.cancelled
      ? `Query cancelled — showing ${r.entries.length} partial entries`
      : r.code !== 0
        ? `Query incomplete (journalctl exit ${r.code}) — showing ${r.entries.length} entries`
        : `${r.entries.length} entries in ${ms} ms`) +
      (r.truncated ? ' · output truncated at safety cap' : '') +
      (r.bad ? ` · ${r.bad} unreadable lines skipped` : '') +
      (bootOverride ? ` · boot ${String(bootOverride).slice(0, 8)}…` : '');
    if (r.hint) { $('queryHint').textContent = r.hint; $('queryHint').hidden = false; }
    else if (r.stderr) { $('queryHint').textContent = r.stderr; $('queryHint').hidden = false; }
  } catch (e) {
    $('queryStatus').textContent = 'Query failed: ' + String(e && e.message || e);
  } finally {
    queryRunning = false;
    $('queryBtn').disabled = false; $('cancelBtn').disabled = true;
  }
}

/* ---------- navigation ---------- */
const VIEWS = ['journal', 'follow', 'kernel', 'failed', 'boots', 'files', 'stats', 'guide', 'settings', 'pro'];
function settingsDirty() {
  if (!state.settings) return false;
  const s = state.settings;
  return Number($('sFont').value) !== s.fontSize ||
    Number($('sLines').value) !== s.lines ||
    $('sScope').value !== s.scope ||
    $('sWrap').checked !== s.wrap ||
    $('sMotion').checked !== s.reducedMotion ||
    $('sScroll').checked !== s.autoscroll;
}
let navigating = false;
async function showView(view, push = true) {
  if (navigating) return false;
  navigating = true;
  try { return await showViewNow(view, push); }
  finally { navigating = false; }
}
async function showViewNow(view, push = true) {
  if (view !== state.view && state.view === 'follow' && state.followRunning) {
    const ok = await backLawConfirm({
      title: 'Stop live follow and leave?',
      body: 'Live follow mode is running. Leaving this screen will stop following new journal entries.',
      keepLabel: 'Stay and keep following', discardLabel: 'Stop follow and leave',
    });
    if (!ok) return false;
    await stopFollow();
  } else if (view !== state.view && state.view === 'settings' && settingsDirty()) {
    const ok = await backLawConfirm({
      title: 'Discard unsaved settings?',
      body: 'LogForge settings have unsaved changes. Discard them and leave, or keep editing?',
      keepLabel: 'Keep editing', discardLabel: 'Discard changes',
    });
    if (!ok) return false;
    applySettings(state.settings);
  }
  const prevView = state.view;
  if (push && state.view !== view) state.history.push(state.view);
  state.view = view;
  state.kernel = view === 'kernel';
  const section = view === 'kernel' ? 'journal' : view;
  for (const v of ['journal', 'follow', 'failed', 'boots', 'files', 'stats', 'guide', 'settings', 'pro']) {
    $('view-' + v).hidden = v !== section;
  }
  document.querySelectorAll('.nav-item').forEach(b =>
    b.classList.toggle('active', b.dataset.view === view));
  $('journalTitle').textContent = state.kernel ? 'Kernel messages' : 'Journal';
  $('backBtn').hidden = state.history.length === 0;
  closeDrawer();
  if (view === 'kernel') runQuery();
  // Journal and Kernel share one section/entries list: returning to Journal
  // from Kernel must re-query, or kernel entries sit under the Journal title.
  if (view === 'journal' && prevView === 'kernel') runQuery();
  if (view === 'failed') loadFailed();
  if (view === 'boots') loadBoots();
  if (view === 'files') loadFiles();
  if (view === 'stats') loadStats();
  return true;
}
function openDrawer() {
  $('drawer').hidden = false; $('scrim').hidden = false;
  $('hamburger').setAttribute('aria-expanded', 'true');
}
function closeDrawer() {
  $('drawer').hidden = true; $('scrim').hidden = true;
  $('hamburger').setAttribute('aria-expanded', 'false');
}

/* ---------- follow ---------- */
function followStatus(text) { $('followStatus').textContent = text; }
async function startFollow() {
  const q = { scope: $('fScope').value,
    priorityMax: $('fPriority').value === '' ? null : Number($('fPriority').value),
    unit: $('fUnit').value.trim(), search: $('fSearch').value.trim(), lines: 1000 };
  let r;
  try { r = await window.logForge.followStart(q); }
  catch (e) { followStatus('Could not start follow: ' + String(e && e.message || e)); return; }
  if (!r.ok) { followStatus(r.error); return; }
  state.followRunning = true; state.followPaused = false; state.followDroppedLocal = 0;
  $('followStart').disabled = true; $('followPause').disabled = false; $('followStop').disabled = false;
  $('followPause').textContent = 'Pause'; $('followPause').setAttribute('aria-pressed', 'false');
  followStatus('Following new journal entries…');
}
async function stopFollow() {
  try { await window.logForge.followStop(); } catch { /* main also stops it on close */ }
  state.followRunning = false; state.followPaused = false;
  $('followStart').disabled = false; $('followPause').disabled = true; $('followStop').disabled = true;
  followStatus('Stopped. No follow process is running.');
}
function onFollowBatch(data) {
  const box = $('followEntries');
  if (!state.followEntries.length) box.textContent = '';
  for (const e of data.entries) state.followEntries.push(e);
  if (state.followEntries.length > FOLLOW_CAP) {
    state.followDroppedLocal += state.followEntries.length - FOLLOW_CAP;
    state.followEntries.splice(0, state.followEntries.length - FOLLOW_CAP);
  }
  state.followDropped = (data.dropped || 0) + state.followDroppedLocal;
  // Rebuild only the visible tail (capped) to keep rendering bounded.
  const visible = state.followEntries.slice(-RENDER_PAGE);
  const frag = document.createDocumentFragment();
  for (const e of visible) frag.appendChild(entryNode(e, $('fSearch').value.trim()));
  box.textContent = ''; box.appendChild(frag);
  $('followCount').textContent =
    `${state.followEntries.length} buffered (cap ${FOLLOW_CAP}), showing last ${visible.length}` +
    (state.followDropped ? `, ${state.followDropped} oldest dropped` : '');
  if ($('followScroll').checked) box.scrollTop = box.scrollHeight;
}

/* ---------- failed / boots / files ---------- */
function simpleTable(headers, rows, onRow) {
  if (!rows.length) return el('p', 'muted', 'None.');
  const table = el('table');
  const thead = el('thead'); const hr = el('tr');
  headers.forEach(h => hr.appendChild(el('th', '', h)));
  thead.appendChild(hr); table.appendChild(thead);
  const tbody = el('tbody');
  rows.forEach(cells => {
    const tr = el('tr', onRow ? 'clickable' : '');
    cells.forEach(c => tr.appendChild(el('td', '', c)));
    if (onRow) tr.addEventListener('click', () => onRow(cells));
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  return table;
}
async function loadFailed() {
  $('failedSystem').textContent = 'Loading…'; $('failedUser').textContent = '';
  let r;
  try { r = await window.logForge.failed(); }
  catch (e) { $('failedSystem').textContent = 'Failed to load: ' + String(e && e.message || e); return; }
  if (r.systemError) $('failedSystem').replaceChildren(el('p', 'hint', 'System manager unavailable: ' + r.systemError));
  const open = cells => { $('qUnit').value = cells[0]; $('qRange').value = 'boot'; showView('journal'); runQuery(); };
  if (!r.systemError) $('failedSystem').replaceChildren(simpleTable(['Unit', 'Load', 'Active', 'Sub', 'Description'],
    r.system.map(u => [u.unit, u.load, u.active, u.sub, u.description]), open));
  $('failedUser').replaceChildren(r.userError
    ? el('p', 'muted', 'User manager unavailable: ' + r.userError)
    : simpleTable(['Unit', 'Load', 'Active', 'Sub', 'Description'],
      r.user.map(u => [u.unit, u.load, u.active, u.sub, u.description]), open));
}
async function loadBoots() {
  $('bootsList').textContent = 'Loading…';
  let r;
  try { r = await window.logForge.boots(); }
  catch (e) { $('bootsList').textContent = 'Failed to load: ' + String(e && e.message || e); return; }
  $('bootsList').replaceChildren(simpleTable(['#', 'Boot ID', 'First entry', 'Last entry'],
    r.boots.map(b => [String(b.index), b.id, b.first, b.last]),
    cells => { void (async () => {
      if (await showView('journal')) { $('qRange').value = 'boot'; runQuery(cells[1]); }
    })(); }));
  if (r.error && !r.boots.length) $('bootsList').appendChild(el('p', 'hint', r.error));
  else if (r.hint) $('bootsList').appendChild(el('p', 'hint', r.hint));
}
async function loadFiles() {
  $('filesPanel').hidden = false; $('fileViewPanel').hidden = true;
  $('filesList').textContent = 'Loading…';
  let r;
  try { r = await window.logForge.files(); }
  catch (e) { $('filesList').textContent = 'Failed to load: ' + String(e && e.message || e); return; }
  const rows = r.files.map(f => [f.name, fmtBytes(f.size),
    f.symlink ? 'link' : 'file',
    !f.allowed ? 'refused (outside allowlist)' : f.readable ? 'readable' : 'not readable by your account']);
  $('filesList').replaceChildren(simpleTable(['File', 'Size', 'Type', 'Access'], rows,
    cells => openFile(cells[0])));
  if (!r.files.length) $('filesList').appendChild(el('p', 'muted', 'No allowlisted log files exist on this system.'));
}
async function openFile(name) {
  let r;
  try { r = await window.logForge.fileRead(name); }
  catch (e) { $('filesList').appendChild(el('p', 'hint', 'Failed to open: ' + String(e && e.message || e))); return; }
  if (!r.ok) { $('filesList').appendChild(el('p', 'hint', r.error)); return; }
  state.fileEntries = r.entries; state.fileRendered = 0;
  $('filesPanel').hidden = true; $('fileViewPanel').hidden = false;
  $('fileTitle').textContent = '/var/log/' + r.name;
  $('fileMeta').textContent = `${fmtBytes(r.size)} total · read last ${fmtBytes(r.tailBytes)}` +
    (r.truncatedHead ? ' (earlier content not read)' : '') + ` · ${r.entries.length} lines`;
  renderFile(true);
}
function renderFile(reset) {
  const needle = $('fileSearch').value.trim().toLowerCase();
  const list = needle
    ? state.fileEntries.filter(e => e.message.toLowerCase().includes(needle))
    : state.fileEntries;
  const box = $('fileEntries');
  if (reset) { box.textContent = ''; state.fileRendered = 0; }
  if (!list.length) box.appendChild(el('p', 'empty', 'No lines match.'));
  const frag = document.createDocumentFragment();
  const end = Math.min(list.length, state.fileRendered + RENDER_PAGE);
  for (let i = state.fileRendered; i < end; i++) frag.appendChild(entryNode(list[i], needle));
  box.appendChild(frag);
  state.fileRendered = end;
  $('fileShowMore').hidden = state.fileRendered >= list.length;
}

/* ---------- statistics ---------- */
function barRows(container, items, red) {
  container.textContent = '';
  const max = Math.max(1, ...items.map(i => i.count));
  for (const item of items) {
    const row = el('div', 'bar-row');
    row.appendChild(el('span', 'name', item.name));
    const track = el('div', 'bar-track');
    const fill = el('div', 'bar-fill' + (red && item.red ? ' red' : ''));
    fill.style.width = Math.round(100 * item.count / max) + '%';
    track.appendChild(fill); row.appendChild(track);
    row.appendChild(el('span', '', String(item.count)));
    container.appendChild(row);
  }
  if (!items.length) container.appendChild(el('p', 'muted', 'No data yet.'));
}
async function loadStats() {
  let r;
  try { r = await window.logForge.stats(); }
  catch (e) { $('statsNote').textContent = 'Statistics failed: ' + String(e && e.message || e); return; }
  const s = r.stats;
  $('statsNote').textContent = s.total
    ? `Statistics for the last journal query (${s.total} entries${r.search ? `, search “${r.search}”` : ''}). Engine: ${r.engine === 'rust' ? 'Rust helper' : 'JavaScript fallback'}.`
    : 'Run a journal query first; statistics describe that result set.';
  const cards = $('statsCards'); cards.textContent = '';
  [['Total entries', s.total], ['Errors (err and above)', s.errors],
   ['Warnings', s.byPriority[4]], ['Search matches', s.matches]].forEach(([lbl, num]) => {
    const c = el('div', 'card');
    c.appendChild(el('div', 'num', String(num)));
    c.appendChild(el('div', 'lbl', lbl));
    cards.appendChild(c);
  });
  barRows($('statsPriority'), PRIORITIES.map((name, i) =>
    ({ name: `${i} ${name}`, count: s.byPriority[i], red: i <= 3 })), true);
  barRows($('statsUnits'), s.topUnits.map(u => ({ name: u.unit, count: u.count })), false);
  drawHourChart(s.byHour);
}
function drawHourChart(byHour) {
  const canvas = $('statsHour');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 900, h = 140;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);
  const max = Math.max(1, ...byHour);
  const bw = (w - 40) / 24;
  ctx.font = '11px sans-serif';
  byHour.forEach((v, i) => {
    const bh = (h - 34) * v / max;
    ctx.fillStyle = '#e8b33c';
    ctx.fillRect(24 + i * bw + 2, h - 22 - bh, Math.max(2, bw - 4), bh);
    if (i % 3 === 0) { ctx.fillStyle = '#b8ad97'; ctx.fillText(String(i), 24 + i * bw + 2, h - 8); }
  });
  ctx.fillStyle = '#b8ad97';
  ctx.fillText('max ' + max, 24, 14);
}

/* ---------- detail modal ---------- */
function openDetail(e) {
  state.detail = e;
  const dl = $('detailBody'); dl.textContent = '';
  [['Time', e.at ? new Date(e.at).toLocaleString() : '—'],
   ['Priority', `${e.priority} (${PRIORITIES[e.priority]})`],
   ['Unit', e.unit || '—'], ['PID', e.pid ? String(e.pid) : '—'],
   ['Message', e.message]].forEach(([k, v]) => {
    dl.appendChild(el('dt', '', k)); dl.appendChild(el('dd', '', v));
  });
  $('detailStatus').textContent = '';
  $('detailModal').hidden = false;
  $('detailClose').focus();
}
function closeDetail() { $('detailModal').hidden = true; state.detail = null; }

/* ---------- settings / init ---------- */
function applySettings(s) {
  state.settings = s;
  document.documentElement.style.setProperty('--log-font', s.fontSize + 'px');
  document.body.classList.toggle('reduced-motion', s.reducedMotion);
  $('entries').classList.toggle('wrap', s.wrap);
  $('followEntries').classList.toggle('wrap', s.wrap);
  $('fileEntries').classList.toggle('wrap', s.wrap);
  $('wrapBtn').textContent = 'Wrap: ' + (s.wrap ? 'on' : 'off');
  $('wrapBtn').setAttribute('aria-pressed', String(s.wrap));
  $('qLines').value = String(s.lines); $('qScope').value = s.scope;
  $('fScope').value = s.scope; $('followScroll').checked = s.autoscroll;
  $('sFont').value = String(s.fontSize); $('sLines').value = String(s.lines);
  $('sScope').value = s.scope; $('sWrap').checked = s.wrap;
  $('sMotion').checked = s.reducedMotion; $('sScroll').checked = s.autoscroll;
}

async function init() {
  const s = await window.logForge.settingsGet();
  applySettings(s);
  const guide = $('guideBody');
  for (const [title, body] of window.LF_GUIDE) {
    const item = el('div', 'guide-item');
    item.appendChild(el('h3', '', title));
    item.appendChild(el('p', '', body));
    guide.appendChild(item);
  }
  try {
    const info = await window.logForge.sysinfo();
    $('sysChip').textContent = `${info.hostname} · ${info.user}` +
      (info.diskUsage ? ` · journal ${info.diskUsage.replace(/^Archived and active journals take up /, '').replace(/ in the file system\.$/, '')}` : '');
    $('engineNote').textContent = 'Statistics engine: ' + (info.engine === 'rust' ? 'Rust helper' : 'JavaScript fallback');
    if (!info.likelySystemJournalAccess) {
      $('queryHint').textContent = 'Your account is not in the systemd-journal or adm group, so system journal entries may be limited. LogForge shows only what your account may read and never asks for administrator rights.';
      $('queryHint').hidden = false;
    }
  } catch { $('sysChip').textContent = 'System information unavailable'; }
  try {
    const r = await window.logForge.units();
    const dl = $('unitList');
    for (const u of r.units) { const o = el('option'); o.value = u; dl.appendChild(o); }
  } catch {}
  showView('journal', false);
  runQuery();
}

$('hamburger').addEventListener('click', () => $('drawer').hidden ? openDrawer() : closeDrawer());
$('scrim').addEventListener('click', closeDrawer);
document.querySelectorAll('.nav-item').forEach(b =>
  b.addEventListener('click', () => showView(b.dataset.view)));
$('backBtn').addEventListener('click', async () => {
  const prev = state.history[state.history.length - 1];
  if (prev && await showView(prev, false)) state.history.pop();
  $('backBtn').hidden = state.history.length === 0;
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeDrawer(); closeDetail(); }
});
$('queryBtn').addEventListener('click', () => runQuery());
$('cancelBtn').addEventListener('click', async () => {
  await window.logForge.cancel();
  $('queryStatus').textContent = 'Query cancelled.';
});
$('qSearch').addEventListener('keydown', e => { if (e.key === 'Enter') runQuery(); });
$('qUnit').addEventListener('keydown', e => { if (e.key === 'Enter') runQuery(); });
$('qRange').addEventListener('change', () => {
  const custom = $('qRange').value === 'custom';
  $('sinceWrap').hidden = !custom; $('untilWrap').hidden = !custom;
});
$('showMore').addEventListener('click', () => renderEntries(false));
$('wrapBtn').addEventListener('click', async () => {
  if (!state.settings || $('wrapBtn').disabled) return;
  const prev = state.settings.wrap;
  const wrap = !prev;
  const paint = value => {
    for (const id of ['entries', 'followEntries', 'fileEntries']) $(id).classList.toggle('wrap', value);
    $('wrapBtn').textContent = 'Wrap: ' + (value ? 'on' : 'off');
    $('wrapBtn').setAttribute('aria-pressed', String(value));
    $('sWrap').checked = value;
  };
  paint(wrap);
  $('wrapBtn').disabled = true;
  try {
    const r = await window.logForge.settingsSet({ ...state.settings, wrap });
    if (!r.ok) throw new Error(r.error || 'unknown error');
    state.settings = r.settings; // persisted: survives restart, not dirty
  } catch (e) {
    paint(prev);
    $('queryStatus').textContent = 'Could not save wrap setting: ' + String(e && e.message || e);
  } finally { $('wrapBtn').disabled = false; }
});
async function doExport(kind) {
  if (!state.entries.length) { $('queryStatus').textContent = 'Nothing to export yet. Run a query first.'; return; }
  let r;
  try { r = await window.logForge.exportEntries(kind, state.entries); }
  catch (e) { $('queryStatus').textContent = 'Export failed: ' + String(e && e.message || e); return; }
  $('queryStatus').textContent = r.ok ? `Exported ${r.count} entries to ${r.filePath}` +
      (r.truncated ? ' (export truncated at 20000 entries)' : '')
    : r.canceled ? 'Export cancelled.' : 'Export failed: ' + (r.error || 'unknown error');
}
$('exportTxt').addEventListener('click', () => doExport('txt'));
$('exportJson').addEventListener('click', () => doExport('json'));

$('followStart').addEventListener('click', startFollow);
$('followStop').addEventListener('click', stopFollow);
$('followPause').addEventListener('click', async () => {
  let r;
  try { r = await window.logForge.followPause(!state.followPaused); }
  catch (e) { followStatus('Pause failed: ' + String(e && e.message || e)); return; }
  if (!r.ok) { followStatus(r.error); return; }
  state.followPaused = r.paused;
  $('followPause').textContent = r.paused ? 'Resume' : 'Pause';
  $('followPause').setAttribute('aria-pressed', String(r.paused));
  followStatus(r.paused
    ? `Paused. New entries keep collecting into the bounded buffer (${r.buffered} buffered, ${r.dropped} dropped).`
    : 'Following new journal entries…');
});
$('followClear').addEventListener('click', () => {
  state.followEntries = []; state.followDropped = 0; state.followDroppedLocal = 0;
  $('followEntries').textContent = '';
  $('followCount').textContent = '';
});
window.logForge.onFollowBatch(onFollowBatch);
window.logForge.onFollowEnded(() => {
  if (state.followRunning) { state.followRunning = false;
    $('followStart').disabled = false; $('followPause').disabled = true; $('followStop').disabled = true;
    followStatus('Follow process ended.'); }
});

$('failedRefresh').addEventListener('click', loadFailed);
$('bootsRefresh').addEventListener('click', loadBoots);
$('filesRefresh').addEventListener('click', loadFiles);
$('fileBack').addEventListener('click', () => {
  $('fileViewPanel').hidden = true; $('filesPanel').hidden = false;
});
$('fileSearch').addEventListener('input', () => renderFile(true));
$('fileShowMore').addEventListener('click', () => renderFile(false));
$('statsRefresh').addEventListener('click', loadStats);
$('settingsSave').addEventListener('click', async () => {
  let r;
  try {
    r = await window.logForge.settingsSet({
      fontSize: Number($('sFont').value), lines: Number($('sLines').value),
      scope: $('sScope').value, wrap: $('sWrap').checked,
      reducedMotion: $('sMotion').checked, autoscroll: $('sScroll').checked,
    });
  } catch (e) { $('settingsStatus').textContent = 'Save failed: ' + String(e && e.message || e); return; }
  if (!r.ok) { $('settingsStatus').textContent = r.error; return; }
  applySettings(r.settings);
  $('settingsStatus').textContent = 'Saved.';
});
$('githubBtn').addEventListener('click', () => window.logForge.openGithub());
$('detailClose').addEventListener('click', closeDetail);
$('detailModal').addEventListener('click', e => { if (e.target === $('detailModal')) closeDetail(); });
$('detailCopy').addEventListener('click', async () => {
  if (!state.detail) return;
  try {
    await navigator.clipboard.writeText(lineText(state.detail));
    $('detailStatus').textContent = 'Copied.';
  } catch { $('detailStatus').textContent = 'Copy failed.'; }
});
$('detailUnit').addEventListener('click', () => {
  if (!state.detail || !state.detail.unit) return;
  $('qUnit').value = state.detail.unit;
  closeDetail(); showView('journal'); runQuery();
});

init();

/* ---------- Back law (2026-12-17) ----------
   Internal Back/navigation is immediate unless unsaved changes or a running
   operation would be lost; then a clear Keep/Discard (or Stay/Cancel)
   choice is shown. The renderer also reports dirty/running state to the
   main process, which asks Stay / Exit before the window closes. */
function backLawConfirm({ title, body, keepLabel = 'Keep editing', discardLabel = 'Discard' }) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;' +
      'align-items:center;justify-content:center;padding:18px;box-sizing:border-box;' +
      'background:rgba(0,0,0,.72)';
    const card = document.createElement('div');
    card.style.cssText = 'box-sizing:border-box;width:min(440px,92vw);max-height:88vh;overflow:auto;' +
      'background:linear-gradient(160deg,#1c1a17,#0a0a0c 55%);color:#f5efe2;' +
      'border:1px solid #e8b33c;border-radius:16px;padding:22px;' +
      'box-shadow:0 18px 50px rgba(0,0,0,.65),inset 0 1px 0 rgba(255,255,255,.14);' +
      'font:15px/1.5 system-ui,sans-serif';
    const h = document.createElement('h2');
    h.textContent = title;
    h.style.cssText = 'margin:0 0 10px;font-size:19px;color:#ffd977;overflow-wrap:anywhere';
    const p = document.createElement('p');
    p.textContent = body;
    p.style.cssText = 'margin:0 0 18px;color:#e8e0cd;overflow-wrap:anywhere';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap';
    const keep = document.createElement('button');
    keep.type = 'button'; keep.textContent = keepLabel;
    keep.style.cssText = 'min-height:44px;padding:10px 18px;border-radius:10px;cursor:pointer;' +
      'background:transparent;color:#ffd977;border:1px solid #e8b33c;font:inherit;font-weight:600';
    const discard = document.createElement('button');
    discard.type = 'button'; discard.textContent = discardLabel;
    discard.style.cssText = 'min-height:44px;padding:10px 18px;border-radius:10px;cursor:pointer;' +
      'background:linear-gradient(160deg,#ff4d55,#b3001b);color:#fff;border:1px solid #ff8a90;' +
      'font:inherit;font-weight:700;box-shadow:inset 0 1px 0 rgba(255,255,255,.35)';
    const done = value => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    };
    const onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
    };
    document.addEventListener('keydown', onKey, true);
    keep.addEventListener('click', () => done(false));
    discard.addEventListener('click', () => done(true));
    overlay.addEventListener('click', e => { if (e.target === overlay) done(false); });
    row.append(keep, discard);
    card.append(h, p, row);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    keep.focus();
  });
}
let __backLawLastState = '';
function backLawReport(bridge, dirty, running, detail) {
  const state = { dirty: !!dirty, running: !!running, detail: detail || '' };
  const key = JSON.stringify(state);
  if (key === __backLawLastState) return;
  __backLawLastState = key;
  try {
    if (bridge && typeof bridge.reportExitState === 'function') bridge.reportExitState(state);
  } catch { /* main process also tracks running work itself */ }
}
function backLawWatch(bridge, check) {
  const tick = () => {
    try {
      const r = check() || {};
      backLawReport(bridge, r.dirty, r.running, r.detail);
    } catch { /* a transient DOM state must never break the app */ }
  };
  tick();
  setInterval(tick, 600);
}

backLawWatch(window.logForge, () => ({
  dirty: settingsDirty(),
  running: !!state.followRunning,
  detail: state.followRunning ? 'Live follow mode is running.'
    : settingsDirty() ? 'LogForge settings have unsaved changes.' : '',
}));
