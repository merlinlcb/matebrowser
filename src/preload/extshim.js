'use strict';
// Registered for every frame and service worker in the tab session, but only acts in an
// extension's own background context (MV3 service worker or MV2 background page).
// Electron doesn't fire chrome.runtime.onInstalled for extensions it loads, and most extensions
// do their first-run setup there (context menus, default settings). This captures the
// listeners and, when main says the extension was just installed or updated, calls them,
// unless Electron already did. Main only answers extension contexts (by worker scope or frame URL).

const { contextBridge, ipcRenderer } = require('electron');

const isWorker = process.type === 'service-worker';
const isBgPage = !isWorker && typeof location !== 'undefined' && location.protocol === 'chrome-extension:' &&
  /_generated_background_page\.html$/.test(location.pathname);

// Runs in the extension's own world. Does nothing where there is no chrome.runtime.onInstalled
// (e.g. a website's service worker).
function wrap() {
  const ev = globalThis.chrome && globalThis.chrome.runtime && globalThis.chrome.runtime.onInstalled;
  if (!ev || ev.__mate) return false;
  const listeners = [];
  let fired = false;
  const add = ev.addListener.bind(ev);
  ev.addListener = (fn) => {
    listeners.push(fn);
    add(function (...a) { fired = true; return fn.apply(this, a); });
  };
  ev.__mate = true;
  Object.defineProperty(globalThis, '__mateInstalled', {
    value: (details) => {
      if (fired) return;
      fired = true;   // also set if Electron delivered it natively first
      for (const fn of listeners) { try { fn(details); } catch (e) { console.error(e); } }
    },
    configurable: false, enumerable: false,
  });
  return true;
}

function inWorld(func, args = []) {
  if (process.contextIsolated && contextBridge.executeInMainWorld) return contextBridge.executeInMainWorld({ func, args });
  return func(...args);   // MV2 background pages run without context isolation: same world
}

if (isWorker || isBgPage) {
  let ok = false;
  try { ok = inWorld(wrap); } catch { /* not available here */ }
  // A worker's IPC handler is attached by main when the worker reports "starting", which can be
  // a moment after this runs: retry a few times. Main keeps the event until we confirm it ran
  // (Electron often restarts a new extension's worker right after loading it).
  const ask = (tries) => ipcRenderer.invoke('mate-ext:installed').then((details) => {
    if (!details) return;
    const fire = () => {
      let ran = false;
      try { ran = inWorld((d) => (globalThis.__mateInstalled ? (globalThis.__mateInstalled(d), true) : false), [details]); } catch { /* gone */ }
      if (ran) ipcRenderer.invoke('mate-ext:installed', true).catch(() => {});
    };
    // a background page's scripts register their listeners while it loads; a worker's top-level
    // script has already run by the time this answer arrives
    if (isBgPage && document.readyState !== 'complete') window.addEventListener('load', fire, { once: true });
    else fire();
  }).catch(() => { if (tries > 0) setTimeout(() => ask(tries - 1), 150); });
  if (ok) ask(isWorker ? 20 : 0);
}
