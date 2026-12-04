'use strict';
// Preload for the browser's own UI (tab strip, toolbar, mate sidebar).
// Exposes a fixed list of channels only; main also checks the sender.

const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
  'ui:init', 'layout:content', 'config:sidebar',
  'tab:new', 'tab:close', 'tab:activate', 'tab:move', 'tab:menu', 'tab:navigate', 'tab:open-url',
  'tab:back', 'tab:forward', 'tab:reload', 'tab:stop', 'tab:home', 'tab:focus', 'tab:zoom',
  'tab:bookmark', 'tab:state', 'menu:main', 'open:internal',
  'find:start', 'find:stop',
  'omnibox:suggest', 'omnibox:show', 'omnibox:hide',
  'mate:state', 'mate:history', 'mate:model', 'mate:reset', 'mate:approve', 'mate:sudo-unlock',
  'mate:sudo-lock', 'mate:tools', 'mate:start-service', 'mate:open-webui', 'mate:page-context',
  'mate:stop', 'mate:chat', 'mate:models-status',
  'spaces:list', 'spaces:peek', 'spaces:close', 'spaces:show',
]);

const EVENTS = new Set([
  'tabs:state', 'downloads:summary', 'find:result', 'omnibox:picked',
  'ui:focus-address', 'ui:find', 'ui:find-next', 'ui:toggle-sidebar', 'ui:focus-mate',
  'ui:fullscreen', 'ui:tab-activated',
  'mate:frame', 'mate:ask', 'mate:reconnect',
  'spaces:state', 'spaces:frame',
]);

contextBridge.exposeInMainWorld('mb', {
  invoke(channel, ...args) {
    if (!INVOKE.has(channel)) return Promise.reject(new Error('blocked channel ' + channel));
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, fn) {
    if (!EVENTS.has(channel)) throw new Error('blocked event ' + channel);
    ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
});
