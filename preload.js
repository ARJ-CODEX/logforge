'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('logForge', {
  reportExitState: state => { ipcRenderer.invoke('back-law:state', state).catch(() => {}); },
  query: q => ipcRenderer.invoke('lf:query', q),
  cancel: () => ipcRenderer.invoke('lf:cancel'),
  followStart: q => ipcRenderer.invoke('lf:follow-start', q),
  followPause: paused => ipcRenderer.invoke('lf:follow-pause', { paused }),
  followStop: () => ipcRenderer.invoke('lf:follow-stop'),
  onFollowBatch: cb => ipcRenderer.on('lf:follow-batch', (_e, data) => cb(data)),
  onFollowEnded: cb => ipcRenderer.on('lf:follow-ended', () => cb()),
  boots: () => ipcRenderer.invoke('lf:boots'),
  failed: () => ipcRenderer.invoke('lf:failed'),
  units: () => ipcRenderer.invoke('lf:units'),
  files: () => ipcRenderer.invoke('lf:files'),
  fileRead: name => ipcRenderer.invoke('lf:file-read', { name }),
  stats: () => ipcRenderer.invoke('lf:stats'),
  sysinfo: () => ipcRenderer.invoke('lf:sysinfo'),
  settingsGet: () => ipcRenderer.invoke('lf:settings-get'),
  settingsSet: s => ipcRenderer.invoke('lf:settings-set', s),
  exportEntries: (kind, entries) => ipcRenderer.invoke('lf:export', { kind, entries }),
  openGithub: () => ipcRenderer.invoke('lf:open-github'),
});
