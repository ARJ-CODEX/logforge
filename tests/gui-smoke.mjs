// GUI simulation (A.R.J): launches the real Electron app under Xvfb, drives it
// over the DevTools protocol, checks rendering, views, search highlight,
// follow mode, overflow at small widths / large fonts, and screenshots.
// Run: xvfb-run -a node tests/gui-smoke.mjs [path-to-electron-or-appimage]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const target = process.argv[2] || path.join(root, 'node_modules/.bin/electron');
const isAppImage = target.endsWith('.AppImage');
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PORT = 9333;

const args = isAppImage
  ? ['--appimage-extract-and-run', '--no-sandbox', `--remote-debugging-port=${PORT}`]
  : ['.', '--no-sandbox', `--remote-debugging-port=${PORT}`];
const app = spawn(target, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' } });
let appErr = '';
app.stderr.on('data', d => { appErr += d; });

async function cdpClient() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
        let id = 0; const pending = new Map();
        ws.onmessage = ev => {
          const m = JSON.parse(ev.data);
          if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
        };
        const send = (method, params = {}) => new Promise(res => {
          const mid = ++id; pending.set(mid, res);
          ws.send(JSON.stringify({ id: mid, method, params }));
        });
        const evaluate = async expression => {
          const r = await send('Runtime.evaluate',
            { expression, awaitPromise: true, returnByValue: true });
          if (r.result?.exceptionDetails) {
            throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
          }
          return r.result?.result?.value;
        };
        return { ws, send, evaluate };
      }
    } catch {}
    await sleep(1000);
  }
  throw new Error('CDP not reachable. stderr: ' + appErr.slice(-500));
}

try {
  const { send, evaluate } = await cdpClient();
  await send('Runtime.enable'); await send('Page.enable');
  // Wait for initial real journal query to render
  let entries = 0;
  for (let i = 0; i < 30; i++) {
    entries = await evaluate(`document.querySelectorAll('#entries .entry').length`);
    if (entries > 0) break;
    await sleep(1000);
  }
  check('journal renders real entries', entries > 0, `${entries} rows`);
  check('title and brand', await evaluate(
    `document.title === 'LogForge' && document.querySelector('h1').textContent === 'LogForge'`));
  check('no script injection surface', await evaluate(
    `document.querySelectorAll('#entries script').length === 0`));

  // Search with highlight (generated marker line)
  const marker = 'logforge-gui-' + Date.now();
  spawnSync('logger', ['-t', 'logforge-sim', marker + ' searchable']);
  await sleep(700);
  await evaluate(`document.getElementById('qRange').value='hour';
    document.getElementById('qSearch').value=${JSON.stringify(marker)};
    document.getElementById('queryBtn').click(); true`);
  await sleep(2500);
  const marks = await evaluate(`document.querySelectorAll('#entries mark').length`);
  check('search highlights matches', marks >= 1, `${marks} mark(s)`);

  // Hamburger + every view
  for (const view of ['follow', 'kernel', 'failed', 'boots', 'files', 'stats', 'guide', 'settings', 'pro', 'journal']) {
    await evaluate(`document.getElementById('hamburger').click();
      document.querySelector('[data-view="${view}"]').click(); true`);
    await sleep(view === 'kernel' ? 2000 : 900);
    const visible = await evaluate(`(() => {
      const sec = document.getElementById('view-${view === 'kernel' ? 'journal' : view}');
      return sec && !sec.hidden && sec.offsetHeight > 0; })()`);
    check(`view ${view} opens`, visible === true);
  }
  check('guide content present', await evaluate(
    `document.querySelectorAll('#guideBody .guide-item').length >= 10`));
  check('stats cards present', await evaluate(
    `document.querySelectorAll('#statsCards .card').length === 4`));
  check('files list present', await evaluate(
    `document.getElementById('filesList').textContent.length > 0`));

  // Follow mode with generated lines, pause, stop
  await evaluate(`document.getElementById('hamburger').click();
    document.querySelector('[data-view="follow"]').click(); true`);
  await sleep(500);
  await evaluate(`document.getElementById('followStart').click(); true`);
  await sleep(800);
  const tag = 'logforge-gui-follow-' + Date.now();
  for (let i = 0; i < 10; i++) spawnSync('logger', ['-t', 'logforge-sim', `${tag} ${i}`]);
  await sleep(3000);
  const followRows = await evaluate(
    `[...document.querySelectorAll('#followEntries .msg')].filter(m => m.textContent.includes(${JSON.stringify(tag)})).length`);
  check('follow shows generated lines', followRows >= 8, `${followRows}/10`);
  await evaluate(`document.getElementById('followPause').click(); true`);
  await sleep(600);
  check('follow pause state', await evaluate(
    `document.getElementById('followPause').textContent === 'Resume'`));
  await evaluate(`document.getElementById('followStop').click(); true`);
  await sleep(800);
  check('follow stop state', await evaluate(
    `document.getElementById('followStatus').textContent.includes('Stopped')`));

  // Overflow: small width + large log font
  await evaluate(`document.getElementById('hamburger').click();
    document.querySelector('[data-view="journal"]').click();
    document.documentElement.style.setProperty('--log-font','20px'); true`);
  await send('Emulation.setDeviceMetricsOverride',
    { width: 760, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(800);
  const overflow = await evaluate(`(() => {
    const bad = [];
    document.querySelectorAll('main *').forEach(n => {
      const r = n.getBoundingClientRect();
      if (r.width > 0 && r.right > document.documentElement.clientWidth + 2 &&
          !n.closest('.entries')) bad.push(n.tagName + '.' + n.className);
    });
    return { docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
             bad: bad.slice(0, 5) };
  })()`);
  check('no page overflow at 760px / 20px log font',
    overflow.docOverflow === false && overflow.bad.length === 0, JSON.stringify(overflow));

  // Keyboard + highlight honesty (fresh5): zero-length regex highlight
  // must not duplicate text; entry rows open detail with Enter; the
  // modal traps Tab and Escape restores focus to the row.
  await evaluate(`document.getElementById('qRange').value='hour';
    document.getElementById('qSearch').value='z{0}';
    document.getElementById('qSearchMode').value='regex';
    document.getElementById('queryBtn').click(); true`);
  await sleep(2500);
  const dup = await evaluate(`(() => {
    const msgs = [...document.querySelectorAll('#entries .msg')];
    return { rows: msgs.length,
      marks: document.querySelectorAll('#entries mark').length,
      maxLen: Math.max(0, ...msgs.map(m => m.textContent.length)) };
  })()`);
  check('zero-length regex highlight duplicates nothing',
    dup.rows > 0 && dup.marks === 0 && dup.maxLen <= 4014, JSON.stringify(dup));
  const kb = await evaluate(`(() => {
    const row = document.querySelector('#entries .entry');
    if (!row) return { ok: false, why: 'no row' };
    row.focus();
    const focused = document.activeElement === row;
    row.dispatchEvent(new KeyboardEvent('keydown',
      { key: 'Enter', bubbles: true, cancelable: true }));
    const opened = !document.getElementById('detailModal').hidden;
    const focusInModal = document.getElementById('detailModal')
      .contains(document.activeElement);
    document.getElementById('detailUnit').focus();
    document.dispatchEvent(new KeyboardEvent('keydown',
      { key: 'Tab', bubbles: true, cancelable: true }));
    const trapped = document.activeElement ===
      document.getElementById('detailClose');
    document.dispatchEvent(new KeyboardEvent('keydown',
      { key: 'Escape', bubbles: true, cancelable: true }));
    const closed = document.getElementById('detailModal').hidden;
    const restored = document.activeElement === row;
    return { ok: focused && opened && focusInModal && trapped && closed && restored,
      focused, opened, focusInModal, trapped, closed, restored };
  })()`);
  check('keyboard: row Enter opens detail, Tab trapped, Escape restores',
    kb.ok === true, JSON.stringify(kb));
  await evaluate(`document.getElementById('qSearchMode').value='literal'; true`);

  await send('Emulation.clearDeviceMetricsOverride');
  await evaluate(`document.getElementById('qSearch').value='';
    document.getElementById('qRange').value='boot';
    document.getElementById('qRange').dispatchEvent(new Event('change'));
    document.documentElement.style.setProperty('--log-font','14px');
    document.getElementById('queryBtn').click(); true`);
  await sleep(2500);
  await sleep(500);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const out = path.join(root, 'assets', isAppImage ? 'gui-smoke-packaged.png' : 'gui-smoke.png');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  check('screenshot saved', fs.statSync(out).size > 10000, out);
} catch (e) {
  check('gui smoke completed', false, String(e && e.message || e));
} finally {
  app.kill('SIGTERM');
  await sleep(1500);
  try { app.kill('SIGKILL'); } catch {}
}
const failed = results.filter(r => !r.ok);
console.log(`\nGUI smoke: ${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
