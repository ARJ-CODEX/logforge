'use strict';
/* LogForge overflow-audit stub (A.R.J) (2026-12-17). Hostile seeded data:
   long unbroken unit names/messages, huge counts, long boot IDs and file
   names, so tools/ui-overflow.js can prove nothing overflows its frame. */
const { contextBridge } = require('electron');
const LONG = 'VeryLongUnbrokenLabelThatMustNeverOverflowItsFrame1234567890';
const PATH = '/home/user/' + 'a-very-long-directory-name/'.repeat(6) +
  'file-name-that-is-also-very-long.txt';
const now = Date.now();
const entries = [
  { at: now, priority: 3, unit: LONG + '.service', pid: 123456789,
    message: LONG + ' failed while opening ' + PATH + ' <script>alert(1)</script>' },
  { at: now - 1000, priority: 4, unit: 'kernel', pid: null,
    message: 'A very long ordinary sentence that keeps going with many words ' +
      'so the row must wrap cleanly inside the entries panel at every width ' +
      'and at a large root font size without pushing the copy button out.' },
  { at: now - 2000, priority: 6, unit: 'ssh.service', pid: 4242,
    message: 'Accepted publickey for user from 2001:0db8:85a3:0000:0000:8a2e:0370:7334 port 54321' },
];
let followCb = null;
let settings = { fontSize: 14, lines: 1000, scope: 'all', wrap: true,
  reducedMotion: false, autoscroll: true };
contextBridge.exposeInMainWorld('logForge', {
  reportExitState: () => {},
  query: async () => ({ ok: true, entries, bad: 123456, truncated: true,
    hint: 'Permission note: ' + LONG + ' ' + PATH }),
  cancel: async () => ({ ok: true, cancelled: true }),
  followStart: async () => {
    setTimeout(() => { if (followCb) followCb({ entries, dropped: 12345 }); }, 60);
    return { ok: true, query: {} };
  },
  followPause: async p => ({ ok: true, paused: p, buffered: 5000, dropped: 12345 }),
  followStop: async () => ({ ok: true, wasRunning: true, dropped: 12345 }),
  onFollowBatch: cb => { followCb = cb; },
  onFollowEnded: () => {},
  onFollowAlerts: () => {},
  dataGet: async () => ({
    presets: [{ id: 'p-long', name: LONG, scope: 'all', priorityMax: 3, unit: '',
      range: 'boot', lines: 1000, search: LONG, searchMode: 'literal', kernel: false }],
    alertRules: [{ id: 'r-long', name: LONG, pattern: LONG, mode: 'literal',
      priorityMax: 3, unit: LONG, cooldownSec: 60, enabled: true }],
    bookmarks: [{ at: now, priority: 3, unit: LONG + '.service', pid: 123456789,
      message: LONG + ' ' + PATH, key: 'k-long', note: '' }],
    notifyAlerts: true,
  }),
  dataSet: async d => ({ ok: true, data: d }),
  boots: async () => ({ ok: true, hint: LONG, boots: [
    { index: -123456, id: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6' + LONG,
      first: 'Wed 2026-12-17 04:45:36 +0330 ' + LONG,
      last: 'Wed 2026-12-17 23:59:59 +0330 ' + LONG },
    { index: 0, id: '0123456789abcdef0123456789abcdef',
      first: 'Tue 2026-12-16 01:02:03 +0330', last: 'Wed 2026-12-17 04:45:36 +0330' },
  ] }),
  failed: async () => ({ ok: true,
    system: [{ unit: LONG + '.service', load: 'loaded', active: 'failed',
      sub: 'failed', description: LONG + ' ' + PATH }],
    user: [{ unit: 'user-' + LONG + '.service', load: 'loaded', active: 'failed',
      sub: 'failed', description: 'User unit with a long description that must wrap ' + LONG }],
    userError: '' }),
  units: async () => ({ ok: true, units: [LONG + '.service', 'ssh.service'] }),
  files: async () => ({ ok: true, files: [
    { name: LONG + '.log', size: 9876543210, symlink: false, allowed: true, readable: true },
    { name: 'syslog', size: 123456789, symlink: true, allowed: false, readable: false },
  ] }),
  fileRead: async name => ({ ok: true, name, size: 9876543210,
    tailBytes: 2097152, truncatedHead: true, entries }),
  stats: async () => ({ ok: true, engine: 'rust', search: LONG, stats: {
    total: 123456789, errors: 98765432, matches: 12345678,
    byPriority: [1111111, 2222222, 3333333, 44444444, 55555555, 6666666, 7777777, 8888888],
    topUnits: [{ unit: LONG + '.service', count: 12345678 },
      { unit: 'kernel', count: 9876543 }],
    byHour: Array.from({ length: 24 }, (_, i) => (i + 1) * 123456),
  }, timeline: { bucketMs: 60000, threshold: 12345,
    buckets: Array.from({ length: 48 }, (_, i) => ({
      start: now - (48 - i) * 60000, end: now - (47 - i) * 60000,
      total: 123456, errors: (i + 1) * 1234 })),
    spikes: [{ start: now - 60000, end: now, errors: 987654, total: 1234567 }] } }),
  sysinfo: async () => ({ ok: true, hostname: LONG, user: LONG, uid: 1000,
    engine: 'rust', likelySystemJournalAccess: true,
    diskUsage: 'Archived and active journals take up 123.4G in the file system.' }),
  settingsGet: async () => settings,
  settingsSet: async s => { settings = { ...settings, ...s }; return { ok: true, settings }; },
  exportEntries: async () => ({ ok: true, filePath: PATH, count: entries.length }),
  openGithub: async () => {},
});
