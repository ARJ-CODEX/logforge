'use strict';
/* logforge visual overflow audit by A.R.J (2026-12-17).
   Renders every view (nav clicks) with hostile seeded data (long unbroken
   labels, paths, IPv6 addresses, huge numbers) at 800x600, 1024x768 and
   1280x800, plus a 22px root-font pass at 800x600 and 1024x768.
   Asserts: document scrollWidth <= clientWidth + 1; no visible element
   bounding box beyond the viewport horizontally (intentional horizontal
   scroll wrappers and clipped/ellipsis regions excluded); text containers
   scrollWidth <= clientWidth + 1 (ellipsis and scroll wrappers allowed);
   big numbers/timers fully inside their card.
   Screenshots of failures go to OVERFLOW_SHOTS or
   ../../desktop-overflow-audit-2026-12-17-shots/<app>/.
   Run: xvfb-run -a node_modules/.bin/electron tools/ui-overflow.js */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const APP = 'logforge';
const STUB = 'ui-overflow-stub.js';
const MARKER = 'VeryLongUnbrokenLabelThatMustNeverOverflowItsFrame1234567890';
/* Extra populated sub-states per view: [view, label, setupJs, cleanupJs]. */
const EXTRAS = [
  [
    "journal",
    "detail-modal",
    "document.querySelector('#entries .entry')?.click()",
    "document.querySelector('#detailClose')?.click()"
  ],
  [
    "follow",
    "live",
    "document.querySelector('#followStart')?.click()",
    "document.querySelector('#followStop')?.click()"
  ],
  [
    "files",
    "file-view",
    "document.querySelector('#filesList tr.clickable')?.click()",
    "document.querySelector('#fileBack')?.click()"
  ]
];
const sleep = ms => new Promise(r => setTimeout(r, ms));
let failures = 0, checks = 0, shots = 0;
const shotDir = process.env.OVERFLOW_SHOTS ||
  path.join(__dirname, '..', '..', 'desktop-overflow-audit-2026-12-17-shots', APP);

const PROBE = `(() => {
  const vw = document.documentElement.clientWidth;
  const docOver = Math.max(document.documentElement.scrollWidth,
    document.body ? document.body.scrollWidth : 0) - vw;
  const desc = el => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    if (typeof el.className === 'string' && el.className.trim())
      s += '.' + el.className.trim().split(/\\s+/).join('.');
    const t = (el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 60);
    return s + (t ? ' "' + t + '"' : '');
  };
  const clipAncestor = el => {
    for (let p = el.parentElement; p && p !== document.body &&
         p !== document.documentElement; p = p.parentElement) {
      if (p.id === 'content' || p.tagName === 'MAIN') continue;
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip')
        return p;
    }
    return null;
  };
  const drawerOff = el => {
    const d = el.closest('#drawer,.drawer');
    if (!d) return false;
    const r = d.getBoundingClientRect();
    return r.right <= 1 || r.left < -1 || getComputedStyle(d).display === 'none';
  };
  const bbox = [], text = [], big = [];
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (el.closest('#scrim,.scrim,#toast,.toast,.sr')) continue;
    if (drawerOff(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const clipped = clipAncestor(el);
    if (!clipped && (r.right > vw + 1 || r.left < -1))
      bbox.push(desc(el) + ' left=' + Math.round(r.left) +
        ' right=' + Math.round(r.right) + ' vw=' + vw);
    const direct = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (direct && !clipped && cs.overflowX === 'visible' &&
        cs.textOverflow !== 'ellipsis' &&
        !/^(INPUT|SELECT|TEXTAREA|OPTION|CANVAS|SVG)$/.test(el.tagName) &&
        el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1)
      text.push(desc(el) + ' scrollW=' + el.scrollWidth + ' clientW=' + el.clientWidth);
  }
  for (const el of document.querySelectorAll(
      '.big,.value,.num,.stat-num,.score,.stat b,.countdown,.bytes,.size')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (drawerOff(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0) continue;
    const card = el.closest('.card,.stat,.cell,.panel,.cat-head,.item');
    const cr = card ? card.getBoundingClientRect() : null;
    const outside = cr ? (r.left < cr.left - 1 || r.right > cr.right + 1)
                       : (r.left < -1 || r.right > vw + 1);
    if (outside || (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1))
      big.push(desc(el) + ' left=' + Math.round(r.left) + ' right=' +
        Math.round(r.right) + (cr ? ' card=[' + Math.round(cr.left) + ',' +
        Math.round(cr.right) + ']' : ' vw=' + vw) +
        ' scrollW=' + el.scrollWidth + ' clientW=' + el.clientWidth);
  }
  return { vw, docOver, bbox: bbox.slice(0, 8), text: text.slice(0, 8),
           big: big.slice(0, 8),
           nBbox: bbox.length, nText: text.length, nBig: big.length };
})()`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1280, height: 800, show: true,
    webPreferences: {
      preload: path.join(__dirname, STUB),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  await win.loadFile(path.join(__dirname, '..', 'index.html'));
  await sleep(1100);
  const js = code => win.webContents.executeJavaScript(code);

  checks++;
  const seeded = await js(`document.body.innerText.includes(${JSON.stringify(MARKER)})`);
  console.log(`${seeded ? 'PASS' : 'FAIL'}  hostile seed rendered (${MARKER})`);
  if (!seeded) failures++;

  const views = await js(
    `[...document.querySelectorAll('[data-view]')].map(b => b.dataset.view)`);
  console.log(`views: ${views.join(', ')}`);

  async function probe(label) {
    await sleep(240); /* let entry animations settle */
    const r = await js(PROBE);
    checks++;
    const ok = r.docOver <= 1 && r.nBbox === 0 && r.nText === 0 && r.nBig === 0;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} docOver=${r.docOver}px ` +
      `bbox=${r.nBbox} text=${r.nText} big=${r.nBig}`);
    if (!ok) {
      failures++;
      for (const k of ['bbox', 'text', 'big'])
        for (const line of r[k]) console.log(`      ${k}: ${line}`);
      if (shots < 16) {
        try {
          fs.mkdirSync(shotDir, { recursive: true });
          const file = path.join(shotDir,
            label.replace(/[^a-z0-9]+/gi, '-') + '.png');
          fs.writeFileSync(file, (await win.capturePage()).toPNG());
          shots++;
          console.log(`      screenshot: ${file}`);
        } catch (e) { console.log(`      screenshot failed: ${e.message}`); }
      }
    }
    return ok;
  }

  const configs = [
    [800, 600, ''], [1024, 768, ''], [1280, 800, ''],
    [800, 600, '22px'], [1024, 768, '22px'],
  ];
  for (const [w, h, font] of configs) {
    win.setSize(w, h);
    await sleep(260);
    await js(`document.documentElement.style.fontSize = ${JSON.stringify(font)}`);
    for (const v of views) {
      await js(`document.querySelector('[data-view="${v}"]')?.click()`);
      await sleep(230);
      await probe(`${v} @${w}x${h}${font ? ' root22px' : ''}`);
      for (const [ev, label, setup, cleanup] of EXTRAS.filter(e => e[0] === v)) {
        await js(setup);
        await sleep(380);
        await probe(`${v}+${label} @${w}x${h}${font ? ' root22px' : ''}`);
        if (cleanup) { await js(cleanup); await sleep(220); }
      }
    }
  }
  await js(`document.documentElement.style.fontSize = ''`);
  console.log(failures
    ? `\nOverflow audit ${APP}: ${failures}/${checks} FAILURES (${shots} screenshots)`
    : `\nOverflow audit ${APP}: all ${checks} checks passed`);
  app.exit(failures ? 1 : 0);
}).catch(e => { console.error('HARNESS ERROR', e); app.exit(2); });
