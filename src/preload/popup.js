'use strict';
// Preload for the address-bar suggestion popup.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('popup', {
  onRender(fn) { ipcRenderer.on('popup:render', (_e, items, selected) => fn(items, selected)); },
  pick(index) { return ipcRenderer.invoke('popup:pick', index); },
});
