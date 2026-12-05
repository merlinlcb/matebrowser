'use strict';
// Mate Browser main process: window, tabs, internal pages, downloads, permissions,
// keyboard shortcuts, and the bridge between the mate sidebar and SysMate.

const {
  app, BrowserWindow, WebContentsView, ipcMain, protocol, session, net, shell, dialog,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const config = require('./config');
const { History, Bookmarks, Downloads, Session, stripUrl } = require('./store');
const { Tabs, resolveInput, isNewTab, PARTITION } = require('./tabs');
const sysmate = require('./sysmate');
const adblock = require('./adblock');
const menus = require('./menus');
const { Spaces } = require('./spaces');
const { Control } = require('./control');
const { Extensions } = require('./extensions');

const SRC = path.join(__dirname, '..');
const PAGES_DIR = path.join(SRC, 'pages');
const PAGE_HOSTS = new Set(['newtab', 'history', 'bookmarks', 'downloads', 'settings', 'accounts', 'models', 'welcome', 'extensions', 'error']);

app.setName('matebrowser');
protocol.registerSchemesAsPrivileged([
  { scheme: 'mate', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// --------------------------------------------------------------------------
// the browser controller (one window for now)
// --------------------------------------------------------------------------

const b = {
  win: null,
  tabs: null,
  popup: null,
  popupShown: false,
  stores: null,
  ses: null,
  downloadItems: new Map(),
  permissionMemo: new Map(),

  send(channel, ...args) {
    if (b.win && !b.win.isDestroyed()) b.win.webContents.send(channel, ...args);
  },
  searchUrl: (q) => config.searchUrl(q),

  newTab(url) {
    b.tabs.create(url || config.get().homepage);
    if (!url) b.send('ui:focus-address');
  },

  openInternal(page, hash = '') {
    const url = `mate://${page}/${hash}`;
    const existing = b.tabs.list.find((t) => t.wc.getURL().startsWith(`mate://${page}/`));
    if (existing) { b.tabs.activate(existing.id); if (hash) existing.wc.loadURL(url); return; }
    const t = b.tabs.active;
    if (t && isNewTab(t.wc.getURL())) t.wc.loadURL(url);
    else b.tabs.create(url);
  },

  toggleBookmark(tab = b.tabs.active) {
    if (!tab) return;
    const url = tab.errorFor || tab.wc.getURL();
    if (!/^(https?|file):/.test(url)) return;
    if (b.stores.bookmarks.find(url)) b.stores.bookmarks.removeUrl(url);
    else b.stores.bookmarks.add(url, tab.wc.getTitle());
    b.tabs.changed();
    b.notifyPages('bookmarks');
  },

  /** Hand page context to the sidebar ("Ask mate about …" in menus). */
  async askMate(extra = {}) {
    const ctx = await b.pageContext();
    b.send('mate:ask', { ...ctx, ...extra });
  },

  async pageContext() {
    const t = b.tabs.active;
    if (!t) return {};
    const url = t.errorFor || t.wc.getURL();
    let selection = '';
    if (/^https?:|^file:/.test(url)) {
      try {
        // isolated world: the page's own scripts can't see or tamper with this read
        selection = await t.wc.executeJavaScriptInIsolatedWorld(1001, [
          { code: 'String(window.getSelection ? window.getSelection() : "")' },
        ]);
      } catch { /* page not scriptable (e.g. pdf viewer) */ }
    }
    return { url, title: t.wc.getTitle(), selection: String(selection || '').slice(0, 6000) };
  },

  notifyPages(kind) {
    for (const t of b.tabs.list) {
      if (t.wc.getURL().startsWith('mate://')) t.wc.send('pages:changed', kind);
    }
  },

  quit() { app.quit(); },
};

// --------------------------------------------------------------------------
// keyboard shortcuts (before-input-event works whichever view has focus)
// --------------------------------------------------------------------------

function handleKey(input) {
  if (input.type !== 'keyDown') return false;
  const ctrl = input.control || input.meta;
  const { shift, alt } = input;
  const k = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  const t = b.tabs.active;
  const nav = t ? t.wc.navigationHistory : null;

  if (ctrl && !alt) {
    if (k === 't' && !shift) { b.newTab(); return true; }
    if (k === 't' && shift) { b.tabs.reopenClosed(); return true; }
    if ((k === 'w' && !shift) || k === 'F4') { if (t) b.tabs.close(t.id); return true; }
    if (k === 'l' && !shift) { b.send('ui:focus-address'); return true; }
    if (k === 'Tab') { b.tabs.cycle(shift ? -1 : 1); return true; }
    if (k === 'PageDown') { b.tabs.cycle(1); return true; }
    if (k === 'PageUp') { b.tabs.cycle(-1); return true; }
    if (/^[1-9]$/.test(input.key) && !shift) { b.tabs.selectIndex(input.key === '9' ? -1 : Number(input.key) - 1); return true; }
    if (k === 'r') { b.tabs.reload(shift); return true; }
    if (k === 'F5') { b.tabs.reload(true); return true; }
    if (k === 'f' && !shift) { b.send('ui:find'); return true; }
    if (k === 'g') { b.send('ui:find-next', shift ? -1 : 1); return true; }
    if (k === '=' || k === '+') { b.tabs.zoom(1); return true; }
    if (k === '-' || k === '_') { b.tabs.zoom(-1); return true; }
    if (k === '0' && !shift) { b.tabs.zoom(0); return true; }
    if (k === 'd' && !shift) { b.toggleBookmark(); return true; }
    if (k === 'h' && !shift) { b.openInternal('history'); return true; }
    if (k === 'j' && !shift) { b.openInternal('downloads'); return true; }
    if (k === 'o' && shift) { b.openInternal('bookmarks'); return true; }
    if (k === 'b' && !shift) { b.send('ui:toggle-sidebar'); return true; }
    if (k === 'k' && shift) { b.send('ui:focus-mate'); return true; }
    if (k === 'i' && shift) { if (t) t.wc.toggleDevTools(); return true; }
    if (k === 'u' && !shift) { if (t && /^https?:/.test(t.wc.getURL())) b.tabs.create('view-source:' + t.wc.getURL(), { afterId: t.id }); return true; }
    if (k === 'p' && !shift) { if (t) t.wc.print(); return true; }
    if (k === 'q' && !shift) { b.quit(); return true; }
    return false;
  }
  if (alt && !ctrl) {
    if (k === 'ArrowLeft') { if (nav && nav.canGoBack()) nav.goBack(); return true; }
    if (k === 'ArrowRight') { if (nav && nav.canGoForward()) nav.goForward(); return true; }
    if (k === 'd') { b.send('ui:focus-address'); return true; }
    if (k === 'Home') { if (t) t.wc.loadURL(config.get().homepage); return true; }
    return false;
  }
  if (!ctrl && !alt) {
    if (k === 'F5') { b.tabs.reload(shift); return true; }
    if (k === 'F6') { b.send('ui:focus-address'); return true; }
    if (k === 'F3') { b.send('ui:find-next', shift ? -1 : 1); return true; }
    if (k === 'F11') { b.win.setFullScreen(!b.win.isFullScreen()); return true; }
    if (k === 'F12') { if (t) t.wc.toggleDevTools(); return true; }
    if (k === 'BrowserBack') { if (nav && nav.canGoBack()) nav.goBack(); return true; }
    if (k === 'BrowserForward') { if (nav && nav.canGoForward()) nav.goForward(); return true; }
  }
  return false;
}

function hookContents(wc) {
  wc.on('before-input-event', (e, input) => { if (handleKey(input)) e.preventDefault(); });
  // mouse back/forward buttons
  wc.on('before-mouse-event', (e, m) => {
    if (m.type !== 'mouseUp' && m.type !== 'mouseDown') return;
    if (m.button !== 'back' && m.button !== 'forward') return;
    e.preventDefault();
    if (m.type !== 'mouseUp') return;
    const nav = b.tabs.active && b.tabs.active.wc.navigationHistory;
    if (!nav) return;
    if (m.button === 'back' && nav.canGoBack()) nav.goBack();
    if (m.button === 'forward' && nav.canGoForward()) nav.goForward();
  });
}

// --------------------------------------------------------------------------
// session: internal pages, permissions, downloads, user agent
// --------------------------------------------------------------------------

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };

function setupSession(ses) {
  ses.protocol.handle('mate', async (req) => {
    const u = new URL(req.url);
    if (!PAGE_HOSTS.has(u.hostname)) return new Response('Not found', { status: 404 });
    const file = u.pathname === '/' || !u.pathname ? `${u.hostname}.html` : path.basename(u.pathname);
    const full = path.join(PAGES_DIR, file);
    if (!fs.existsSync(full)) return new Response('Not found', { status: 404 });
    const r = await net.fetch(pathToFileURL(full).toString());
    return new Response(r.body, {
      headers: { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' },
    });
  });

  // Drop the Electron/app tokens so sites see a normal Chrome UA (some refuse "Electron").
  const ua = ses.getUserAgent().replace(/\s(matebrowser|Electron)\/\S+/g, '');
  ses.setUserAgent(ua);
  app.userAgentFallback = ua;

  const ASK = new Set(['media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'display-capture', 'openExternal', 'idle-detection', 'storage-access', 'top-level-storage-access']);
  const ALLOW = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock', 'keyboardLock', 'window-management']);
  const LABEL = { media: 'use your camera/microphone', geolocation: 'know your location', notifications: 'show notifications',
    'display-capture': 'capture your screen', openExternal: 'open an external application', midi: 'use MIDI devices',
    midiSysex: 'use MIDI devices', 'idle-detection': 'know when you are idle',
    'storage-access': 'use its cookies on other sites', 'top-level-storage-access': 'use its cookies on other sites' };

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    // agent Spaces never get a prompt (it would pop up over the user) and never get device access
    if (wc && b.spaces && b.spaces.owns(wc)) return callback(permission === 'clipboard-sanitized-write' || permission === 'fullscreen');
    if (ALLOW.has(permission)) return callback(true);
    if (!ASK.has(permission)) return callback(false);
    let origin = '';
    try { origin = new URL(details.requestingUrl || wc.getURL()).origin; } catch { /* keep empty */ }
    const key = origin + '|' + permission;
    if (b.permissionMemo.has(key)) return callback(b.permissionMemo.get(key));
    let what = LABEL[permission] || permission;
    if (permission === 'openExternal' && details.externalURL) what += ` (${details.externalURL.split(':')[0]}:)`;
    dialog.showMessageBox(b.win, {
      type: 'question',
      buttons: ['Allow', 'Block'],
      defaultId: 1,
      cancelId: 1,
      message: `${origin || 'This page'} wants to ${what}.`,
      detail: 'The choice is remembered until Mate Browser restarts.',
    }).then(({ response }) => {
      const ok = response === 0;
      b.permissionMemo.set(key, ok);
      callback(ok);
    });
  });
  ses.setPermissionCheckHandler((wc, permission, origin) => {
    if (wc && b.spaces && b.spaces.owns(wc)) return false;
    if (ALLOW.has(permission)) return true;
    return b.permissionMemo.get(origin + '|' + permission) === true;
  });

  ses.on('will-download', (_e, item) => {
    const dir = config.get().downloads.dir || app.getPath('downloads');
    const target = uniquePath(dir, item.getFilename());
    item.setSavePath(target);
    const rec = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      url: item.getURL(),
      filename: path.basename(target),
      path: target,
      state: 'progressing',
      received: 0,
      total: item.getTotalBytes(),
      started: Date.now(),
    };
    b.downloadItems.set(rec.id, item);
    b.stores.downloads.add(rec);
    const update = () => {
      rec.received = item.getReceivedBytes();
      rec.total = item.getTotalBytes();
      rec.paused = item.isPaused();
      b.stores.downloads.changed();
      pushDownloads();
    };
    item.on('updated', (_ev, state) => { rec.state = state === 'interrupted' ? 'interrupted' : 'progressing'; update(); });
    item.once('done', (_ev, state) => {
      rec.state = state; // completed | cancelled | interrupted
      b.downloadItems.delete(rec.id);
      update();
      b.stores.downloads.flush();
    });
    pushDownloads();
  });
}

function uniquePath(dir, name) {
  name = name.replace(/[/\0]/g, '_') || 'download';
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${stem} (${i})${ext}`);
  return p;
}

let dlTimer = null;
function pushDownloads() {
  if (dlTimer) return;
  dlTimer = setTimeout(() => {
    dlTimer = null;
    const active = b.stores.downloads.list().filter((d) => d.state === 'progressing');
    const total = active.reduce((s, d) => s + (d.total || 0), 0);
    const got = active.reduce((s, d) => s + (d.received || 0), 0);
    b.send('downloads:summary', { active: active.length, progress: total ? got / total : -1 });
    b.notifyPages('downloads');
  }, 250);
}

// --------------------------------------------------------------------------
// IPC: browser chrome (toolbar, tabs, sidebar)
// --------------------------------------------------------------------------

function fromChrome(e) {
  if (!b.win || e.sender !== b.win.webContents) throw new Error('not allowed');
}
function chromeHandle(ch, fn) {
  ipcMain.handle(ch, (e, ...args) => { fromChrome(e); return fn(...args); });
}

function omniboxSuggest(text) {
  const raw = String(text || '');
  const q = raw.trim();
  if (!q) return { items: [], autofill: '' };
  const items = [];
  const seen = new Set();
  const push = (it) => { if (!seen.has(it.url)) { seen.add(it.url); items.push(it); } };

  const lower = q.toLowerCase();
  const hist = b.stores.history.suggest(q, 8);
  const marks = b.stores.bookmarks.list().filter((m) => {
    const hay = (m.url + ' ' + m.title).toLowerCase();
    return lower.split(/\s+/).every((t) => hay.includes(t));
  }).slice(0, 4);

  // inline completion: typed text is a prefix of a known site
  let autofill = '';
  if (!/\s/.test(q) && raw === raw.trimStart()) {
    for (const e of [...marks, ...hist]) {
      const bare = stripUrl(e.url);
      if (!bare.toLowerCase().startsWith(lower)) continue;
      const host = bare.split('/')[0];
      if (lower.length < host.length) { autofill = host; break; }
      const nextSlash = bare.indexOf('/', lower.length + 1);
      autofill = nextSlash > 0 ? bare.slice(0, nextSlash) : bare;
      break;
    }
  }

  const target = resolveInput(autofill || q);
  const engines = config.engines();
  const eng = engines[config.get().search.engine] || engines.duckduckgo;
  const searchFor = config.searchUrl(q);
  if (autofill || target !== searchFor) push({ type: 'url', title: autofill || q, url: target });
  else push({ type: 'search', title: `${q} — search ${eng.name}`, url: searchFor });

  for (const m of marks) push({ type: 'bookmark', title: m.title, url: m.url });
  for (const h of hist) push({ type: 'history', title: h.title || h.url, url: h.url });
  if (items[0].type !== 'search') push({ type: 'search', title: `${q} — search ${eng.name}`, url: searchFor });

  return { items: items.slice(0, 8), autofill };
}

function setupIpc() {
  chromeHandle('ui:init', () => {
    const c = config.get();
    return { sidebar: c.sidebar, homepage: c.homepage, sysmateUrl: sysmate.base() };
  });
  chromeHandle('layout:content', (rect) => {
    b.tabs.layout(rect);
    if (b.popupShown) b.win.contentView.addChildView(b.popup); // keep popup above
  });
  chromeHandle('config:sidebar', (s) => {
    const open = Boolean(s.open);
    const width = Math.max(280, Math.min(900, Number(s.width) || 400));
    config.update({ sidebar: { open, width } });
  });

  chromeHandle('tab:new', (url) => b.newTab(url));
  chromeHandle('tab:close', (id) => b.tabs.close(id));
  chromeHandle('tab:activate', (id) => b.tabs.activate(id));
  chromeHandle('tab:move', (id, index) => b.tabs.move(id, index));
  chromeHandle('tab:menu', (id) => menus.tabMenu(b, id));
  chromeHandle('tab:navigate', (text) => {
    b.tabs.navigate(text);
    b.tabs.active?.wc.focus();
  });
  chromeHandle('tab:open-url', (url, background) => {
    if (/^(https?|mate):/.test(url)) b.tabs.create(url, { background: Boolean(background) });
  });
  chromeHandle('tab:back', () => { const n = b.tabs.active?.wc.navigationHistory; if (n?.canGoBack()) n.goBack(); });
  chromeHandle('tab:forward', () => { const n = b.tabs.active?.wc.navigationHistory; if (n?.canGoForward()) n.goForward(); });
  chromeHandle('tab:reload', (hard) => b.tabs.reload(Boolean(hard)));
  chromeHandle('tab:stop', () => b.tabs.active?.wc.stop());
  chromeHandle('tab:home', () => b.tabs.active?.wc.loadURL(config.get().homepage));
  chromeHandle('tab:focus', () => b.tabs.active?.wc.focus());
  chromeHandle('tab:zoom', (dir) => b.tabs.zoom(dir));
  chromeHandle('tab:bookmark', () => b.toggleBookmark());
  chromeHandle('tab:state', () => b.tabs.snapshot());
  chromeHandle('menu:main', (x, y) => menus.mainMenu(b, x, y));
  chromeHandle('menu:extensions', (x, y) => menus.extensionsMenu(b, x, y));
  chromeHandle('open:internal', (page) => { if (PAGE_HOSTS.has(page)) b.openInternal(page); });

  chromeHandle('find:start', (text, forward, findNext) => {
    const t = b.tabs.active;
    if (!t || !text) { t?.wc.stopFindInPage('clearSelection'); return; }
    t.wc.findInPage(String(text), { forward: forward !== false, findNext: Boolean(findNext) });
  });
  chromeHandle('find:stop', () => b.tabs.active?.wc.stopFindInPage('clearSelection'));

  chromeHandle('omnibox:suggest', (text) => omniboxSuggest(text));
  chromeHandle('omnibox:show', (rect, items, selected) => {
    if (!items || !items.length) return hidePopup();
    b.popup.setBounds({
      x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width),
      height: Math.min(items.length * 40 + 10, 400),
    });
    b.win.contentView.addChildView(b.popup);
    b.popupShown = true;
    b.popup.webContents.send('popup:render', items, selected);
  });
  chromeHandle('omnibox:hide', () => hidePopup());

  // --- mate sidebar -> SysMate ---
  chromeHandle('mate:state', () => sysmate.state());
  chromeHandle('mate:models-status', () => sysmate.models('status'));
  chromeHandle('mate:history', () => sysmate.history());
  chromeHandle('mate:model', (m) => sysmate.setModel(String(m)));
  chromeHandle('mate:reset', () => sysmate.reset());
  chromeHandle('mate:approve', (id, ok, note) => sysmate.approve(String(id), Boolean(ok), String(note || '').slice(0, 500)));
  chromeHandle('mate:sudo-unlock', (pw) => sysmate.sudoUnlock(String(pw)));
  chromeHandle('mate:sudo-lock', () => sysmate.sudoLock());
  chromeHandle('mate:tools', () => sysmate.tools());
  chromeHandle('mate:start-service', () => sysmate.startService());
  chromeHandle('mate:open-webui', () => shell.openExternal(sysmate.base()));
  chromeHandle('mate:page-context', () => b.pageContext());
  chromeHandle('mate:stop', () => sysmate.stop());
  chromeHandle('mate:chat', (message) => {
    sysmate.chat(String(message), (frame) => b.send('mate:frame', frame))
      .catch((err) => b.send('mate:frame', { type: 'error', text: err.message }))
      .finally(() => b.send('mate:frame', { type: '_end' }));
    return true;
  });

  // --- agent Spaces (badges + peek panel) ---
  chromeHandle('spaces:list', () => ({ list: b.spaces.list(), peek: b.spaces.peekId }));
  chromeHandle('spaces:peek', (id) => b.spaces.peek(id ? Number(id) : null));
  chromeHandle('spaces:close', (id) => b.spaces.close(Number(id)));
  chromeHandle('spaces:show', (id) => {
    const s = b.spaces.get(Number(id));
    const url = s && s.wc.getURL();
    if (url && /^https?:/.test(url)) b.tabs.create(url);
  });

  // --- omnibox popup -> chrome ---
  ipcMain.handle('popup:pick', (e, index) => {
    if (!b.popup || e.sender !== b.popup.webContents) throw new Error('not allowed');
    b.send('omnibox:picked', Number(index));
  });

  setupPagesIpc();
}

function hidePopup() {
  if (b.popupShown) b.win.contentView.removeChildView(b.popup);
  b.popupShown = false;
}

// --------------------------------------------------------------------------
// IPC: internal mate:// pages (history, bookmarks, downloads, settings, newtab)
// --------------------------------------------------------------------------

function pagesHandle(ch, fn) {
  ipcMain.handle(ch, (e, ...args) => {
    const url = e.senderFrame ? e.senderFrame.url : '';
    if (!url.startsWith('mate://') || !b.tabs.byContents(e.sender)) throw new Error('not allowed');
    return fn(e, ...args);
  });
}

function setupPagesIpc() {
  pagesHandle('pages:history', (_e, q) => b.stores.history.list(String(q || ''), 500));
  pagesHandle('pages:history-delete', (_e, url) => { b.stores.history.remove(String(url)); });
  pagesHandle('pages:history-clear', async () => {
    const { response } = await dialog.showMessageBox(b.win, {
      type: 'warning', buttons: ['Clear history', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Clear all browsing history?',
      detail: 'Cookies and sign-ins are kept. Only the list of visited pages is removed.',
    });
    if (response === 0) b.stores.history.clear();
    return response === 0;
  });
  pagesHandle('pages:bookmarks', () => b.stores.bookmarks.list());
  pagesHandle('pages:bookmark-add', (_e, url, title) => {
    if (!/^(https?|file):/.test(String(url))) return null;
    const r = b.stores.bookmarks.add(String(url), String(title || ''));
    b.tabs.changed(); b.notifyPages('bookmarks');
    return r;
  });
  pagesHandle('pages:bookmark-update', (_e, id, fields) => {
    const r = b.stores.bookmarks.update(String(id), fields || {});
    b.tabs.changed(); b.notifyPages('bookmarks');
    return r;
  });
  pagesHandle('pages:bookmark-remove', (_e, id) => { b.stores.bookmarks.remove(String(id)); b.tabs.changed(); b.notifyPages('bookmarks'); });
  pagesHandle('pages:downloads', () => b.stores.downloads.list());
  pagesHandle('pages:download-action', (_e, id, action) => {
    const rec = b.stores.downloads.get(String(id));
    if (!rec) return;
    const item = b.downloadItems.get(rec.id);
    if (action === 'open') shell.openPath(rec.path);
    else if (action === 'show') shell.showItemInFolder(rec.path);
    else if (action === 'cancel' && item) item.cancel();
    else if (action === 'pause' && item) item.pause();
    else if (action === 'resume' && item && item.canResume()) item.resume();
    else if (action === 'retry' && b.tabs.active) b.tabs.active.wc.downloadURL(rec.url);
  });
  pagesHandle('pages:downloads-clear', () => { b.stores.downloads.clear(); b.notifyPages('downloads'); });
  pagesHandle('pages:config', () => ({
    config: config.get(),
    engines: config.engines(),
    file: config.CONFIG_FILE,
    dataDir: app.getPath('userData'),
    adblock: { active: adblock.isEnabled(), blocked: adblock.blocked() },
    versions: { app: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome },
  }));
  pagesHandle('pages:config-set', (_e, patch) => {
    const p = patch || {};
    const clean = {};
    if (p.search && typeof p.search.engine === 'string' && config.engines()[p.search.engine]) clean.search = { engine: p.search.engine };
    if (typeof p.homepage === 'string' && /^(https?|mate):/.test(p.homepage)) clean.homepage = p.homepage;
    if (typeof p.restoreSession === 'boolean') clean.restoreSession = p.restoreSession;
    if (p.sysmate && typeof p.sysmate.url === 'string' && /^https?:\/\/[^\s]+$/.test(p.sysmate.url)) clean.sysmate = { url: p.sysmate.url };
    if (p.downloads && typeof p.downloads.dir === 'string') clean.downloads = { dir: p.downloads.dir };
    if (p.agent && typeof p.agent === 'object') {
      const doms = (v) => (Array.isArray(v) ? v : []).map((x) => String(x).trim().toLowerCase())
        .filter((x) => /^[a-z0-9*][a-z0-9*.-]{0,99}$/.test(x)).slice(0, 300);
      clean.agent = {};
      if (Array.isArray(p.agent.denyDomains)) clean.agent.denyDomains = doms(p.agent.denyDomains);
      if (Array.isArray(p.agent.allowDomains)) clean.agent.allowDomains = doms(p.agent.allowDomains);
      if (Number.isFinite(p.agent.maxSpaces)) clean.agent.maxSpaces = Math.max(1, Math.min(12, Math.round(p.agent.maxSpaces)));
    }
    if (p.adblock && typeof p.adblock.enabled === 'boolean') {
      clean.adblock = { enabled: p.adblock.enabled };
      if (p.adblock.enabled) {
        adblock.enable(b.ses, app.getPath('userData')).catch((err) => console.error('adblock:', err.message));
      } else {
        adblock.disable();
      }
    }
    config.update(clean);
    if (clean.sysmate) b.send('mate:reconnect');
    return config.get();
  });
  // mail/calendar/Paperclip setup: only the mate://accounts page may call it
  pagesHandle('pages:setup', (e, action, payload) => {
    if (new URL(e.senderFrame.url).hostname !== 'accounts') throw new Error('not allowed');
    return sysmate.setup(String(action), payload);
  });
  // model wizard/picker/serve: only mate://welcome and mate://models may call it
  pagesHandle('pages:models', async (e, action, payload) => {
    const host = new URL(e.senderFrame.url).hostname;
    if (host !== 'models' && host !== 'welcome') throw new Error('not allowed');
    const act = String(action);
    if (act === 'done') {                   // the wizard finished: don't open it again
      config.update({ setup: { modelDone: true } });
      b.send('mate:reconnect');
      return { ok: true };
    }
    if (act === 'open-sidebar') { b.send('ui:focus-mate'); return { ok: true }; }
    if (act === 'start-sysmate') return sysmate.startService();
    if (act === 'choose') {
      const r = await sysmate.setModel(String((payload || {}).model || ''));
      if (r.ok) b.send('mate:reconnect');
      return r;
    }
    const r = await sysmate.models(act, payload);
    if (r.ok && (act === 'prefs' || act === 'test' || act === 'start')) b.send('mate:reconnect');
    return r;
  });
  // import from Chrome/Chromium/Brave: only mate://settings may call it
  pagesHandle('pages:import', async (e, action, payload) => {
    if (new URL(e.senderFrame.url).hostname !== 'settings') throw new Error('not allowed');
    const chromeimport = require('./chromeimport');
    let extra = [];
    try { extra = JSON.parse(process.env.MATEBROWSER_IMPORT_ROOTS || '[]'); } catch { /* ignore */ }
    const list = chromeimport.profiles(extra);
    if (action === 'list') return list.map(({ dir, ...p }) => p);
    if (action !== 'run') throw new Error('unknown action');
    const p = payload || {};
    const profile = list.find((x) => x.id === p.id);
    if (!profile) return { ok: false, error: 'That profile is gone.' };
    try {
      const r = await chromeimport.run({ ses: b.ses, bookmarksStore: b.stores.bookmarks, profile,
        what: { bookmarks: !!p.bookmarks, cookies: !!p.cookies } });
      if (r.bookmarks) { b.tabs.changed(); b.notifyPages('bookmarks'); }
      return { ok: true, ...r };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  // extensions: only mate://extensions may call it
  pagesHandle('pages:extensions', async (e, action, payload) => {
    if (new URL(e.senderFrame.url).hostname !== 'extensions') throw new Error('not allowed');
    const x = b.ext;
    const p = payload || {};
    if (!x || !x.ready) return { ok: false, error: 'Extensions are still loading.' };
    switch (String(action)) {
      case 'list': return { ok: true, list: x.list(), autoUpdate: x.cfg().autoUpdate };
      case 'enable': return x.setEnabled(String(p.key), Boolean(p.on));
      case 'remove': return x.remove(String(p.key));
      case 'options': return x.openOptions(String(p.key));
      case 'install-chrome': return x.installChrome(String(p.input || ''));
      case 'install-firefox': return x.installFirefox(String(p.input || ''));
      case 'updates': return x.checkUpdates();
      case 'auto-update': config.update({ extensions: { autoUpdate: Boolean(p.on) } }); return { ok: true, restart: true };
      case 'add-unpacked': {
        const r = await dialog.showOpenDialog(b.win, { title: 'Choose the extension folder (the one with manifest.json)', properties: ['openDirectory'] });
        if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
        return x.addUnpacked(r.filePaths[0]);
      }
      case 'open-store': b.tabs.create('https://chromewebstore.google.com/category/extensions'); return { ok: true };
      case 'open-amo': b.tabs.create('https://addons.mozilla.org/firefox/extensions/'); return { ok: true };
      default: throw new Error('unknown action');
    }
  });
  pagesHandle('pages:pick-dir', async () => {
    const r = await dialog.showOpenDialog(b.win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? '' : r.filePaths[0];
  });
  pagesHandle('pages:search', (e, q) => {
    const tab = b.tabs.byContents(e.sender);
    if (tab) b.tabs.navigate(String(q), tab);
  });
  pagesHandle('pages:clear-data', async (_e, what) => {
    const { response } = await dialog.showMessageBox(b.win, {
      type: 'warning', buttons: ['Clear', 'Cancel'], defaultId: 1, cancelId: 1,
      message: what === 'cache' ? 'Clear the browser cache?' : 'Clear all cookies and site data?',
      detail: what === 'cache' ? 'Sign-ins are kept.' : 'You will be signed out of every site.',
    });
    if (response !== 0) return false;
    if (what === 'cache') await b.ses.clearCache();
    else await b.ses.clearStorageData();
    return true;
  });
}

// --------------------------------------------------------------------------
// window
// --------------------------------------------------------------------------

function createWindow() {
  const saved = b.stores.session.data.bounds || {};
  b.win = new BrowserWindow({
    width: saved.width || 1400,
    height: saved.height || 900,
    x: saved.x,
    y: saved.y,
    minWidth: 640,
    minHeight: 400,
    show: false,
    title: 'Mate Browser',
    icon: path.join(SRC, 'renderer', 'icon.png'),
    backgroundColor: '#0e1116',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(SRC, 'preload', 'chrome.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  b.win.setMenu(null);
  if (saved.maximized) b.win.maximize();
  b.win.loadFile(path.join(SRC, 'renderer', 'chrome.html'));
  b.win.once('ready-to-show', () => b.win.show());

  const wc = b.win.webContents;
  hookContents(wc);
  wc.on('context-menu', (_e, p) => menus.chromeMenu(b, p));
  wc.on('will-navigate', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));

  // omnibox suggestion popup: a small view drawn above the page
  b.popup = new WebContentsView({
    webPreferences: { preload: path.join(SRC, 'preload', 'popup.js'), sandbox: true, contextIsolation: true },
  });
  b.popup.setBackgroundColor('#00000000');
  b.popup.webContents.loadFile(path.join(SRC, 'renderer', 'popup.html'));

  b.tabs = new Tabs({
    win: b.win,
    stores: b.stores,
    onChange: (snap) => {
      b.send('tabs:state', snap);
      b.stores.session.data.tabs = b.tabs.sessionUrls();
      b.stores.session.data.active = b.tabs.list.indexOf(b.tabs.active);
      b.stores.session.changed();
    },
    onCreated: (twc, tab) => {
      hookContents(twc);
      if (b.ext) b.ext.addTab(twc);
      twc.on('context-menu', (_e, p) => menus.pageMenu(b, tab, p));
      twc.on('will-navigate', (e, url) => {
        // web pages may not navigate into the browser's own pages
        if (url.startsWith('mate:') && !twc.getURL().startsWith('mate:')) e.preventDefault();
      });
    },
    onActivated: (t) => { hidePopup(); if (b.ext) b.ext.selectTab(t.wc); b.send('ui:tab-activated'); },
    onFound: (r) => b.send('find:result', { active: r.activeMatchOrdinal, matches: r.matches }),
    onFullscreen: (on) => {
      b.win.setFullScreen(on);
      b.send('ui:fullscreen', on);
    },
  });

  const saveBounds = () => {
    if (b.win.isDestroyed() || b.win.isFullScreen()) return;
    const max = b.win.isMaximized();
    b.stores.session.data.bounds = { ...(max ? b.stores.session.data.bounds : b.win.getNormalBounds()), maximized: max };
    b.stores.session.changed();
  };
  b.win.on('resize', saveBounds);
  b.win.on('move', saveBounds);
  b.win.on('close', () => { b.tabs.quitting = true; saveBounds(); });
  b.win.on('closed', () => {
    b.win = null;
    // hidden Space windows would otherwise keep the app alive with no UI
    if (b.spaces) b.spaces.closeAll();
    app.quit();
  });

  // restore last session, then any URLs from the command line
  const sess = b.stores.session.data;
  const urls = startupUrls(process.argv);
  if (config.get().restoreSession && sess.tabs && sess.tabs.length) {
    sess.tabs.forEach((u, i) => b.tabs.create(u, { background: i !== sess.active }));
    if (!b.tabs.active) b.tabs.selectIndex(0);
  } else if (!urls.length) {
    b.tabs.create(config.get().homepage);
  }
  for (const u of urls) b.tabs.create(u);
}

/**
 * First run (phase 4): until the model wizard has been finished once, open mate://welcome
 * whenever mate has no usable model. A profile whose SysMate already has a working model
 * (an existing install) is marked done silently. An older SysMate without /api/models (404)
 * is left alone.
 */
async function firstRunCheck() {
  if ((config.get().setup || {}).modelDone || process.env.MATEBROWSER_NO_WELCOME) return;
  const r = await sysmate.models('status');
  if (r.ok && r.data.ready && r.data.ready.ok) { config.update({ setup: { modelDone: true } }); return; }
  if (!r.ok && !r.down) return;
  b.openInternal('welcome');
}

function startupUrls(argv) {
  return argv.slice(1).filter((a) => /^(https?|file|mate):/i.test(a));
}

// --------------------------------------------------------------------------
// lifecycle
// --------------------------------------------------------------------------

app.on('second-instance', (_e, argv) => {
  if (!b.win) return;
  if (b.win.isMinimized()) b.win.restore();
  b.win.focus();
  const urls = startupUrls(argv);
  if (urls.length) urls.forEach((u) => b.tabs.create(u));
  else b.newTab();
});

app.whenReady().then(async () => {
  config.load();
  const dataDir = app.getPath('userData');
  b.stores = {
    history: new History(dataDir),
    bookmarks: new Bookmarks(dataDir),
    downloads: new Downloads(dataDir),
    session: new Session(dataDir),
  };
  b.ses = session.fromPartition(PARTITION);
  setupSession(b.ses);
  setupIpc();
  // registers the extension preloads synchronously, so they apply to the first tabs too;
  // the installed extensions finish loading in the background
  b.ext = new Extensions(b);
  b.ext.init().catch((err) => console.error('extensions:', err.message));
  b.spaces = new Spaces({
    partition: PARTITION,
    onChange: (list, peek) => b.send('spaces:state', { list, peek }),
    onFrame: (id, dataUrl) => b.send('spaces:frame', id, dataUrl),
  });
  createWindow();
  b.control = new Control({
    spaces: b.spaces,
    userTabs: () => b.tabs.list.map((t) => ({ title: t.wc.getTitle(), url: b.tabs.displayUrl(t), active: t === b.tabs.active })),
    showTab: (url) => b.tabs.create(url, { background: true }),
    resolveUrl: (text) => resolveInput(text),
  });
  b.control.start().catch((err) => console.error('control socket:', err.message));
  firstRunCheck().catch((err) => console.error('first run:', err.message));

  if (config.get().adblock.enabled) {
    adblock.enable(b.ses, dataDir)
      .catch((err) => console.error('adblock: could not load filter lists:', err.message));
  }
});

app.on('before-quit', () => {
  if (b.tabs) b.tabs.quitting = true;
  if (b.control) b.control.stop();
  if (b.stores) Object.values(b.stores).forEach((s) => { try { s.flush(); } catch (err) { console.error(err); } });
});

app.on('window-all-closed', () => app.quit());

// any webContents we didn't create ourselves (popups, devtools) still gets the shortcuts
app.on('web-contents-created', (_e, wc) => {
  wc.on('did-create-window', (win) => {
    win.setMenu(null);
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) b.tabs.create(url);
      return { action: 'deny' };
    });
  });
});

// exposed for test/smoke.js only
module.exports = b;
