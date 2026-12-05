'use strict';
// Preload for every tab. It only exposes anything on the browser's own mate:// pages;
// on web pages it does nothing at all. Main re-checks the sender frame URL as well.

const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'mate:') {
  const INVOKE = new Set([
    'pages:history', 'pages:history-delete', 'pages:history-clear',
    'pages:bookmarks', 'pages:bookmark-add', 'pages:bookmark-update', 'pages:bookmark-remove',
    'pages:downloads', 'pages:download-action', 'pages:downloads-clear',
    'pages:config', 'pages:config-set', 'pages:pick-dir', 'pages:search', 'pages:clear-data', 'pages:setup',
    'pages:models', 'pages:import', 'pages:extensions',
  ]);
  contextBridge.exposeInMainWorld('matePages', {
    invoke(channel, ...args) {
      if (!INVOKE.has(channel)) return Promise.reject(new Error('blocked channel ' + channel));
      return ipcRenderer.invoke(channel, ...args);
    },
    onChanged(fn) { ipcRenderer.on('pages:changed', (_e, kind) => fn(kind)); },
  });
}
