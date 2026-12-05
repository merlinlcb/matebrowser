'use strict';
// Tabs: one sandboxed WebContentsView per tab, all in the shared persist:main session.
// Only the active tab's view is attached to the window; the rest keep running detached.

const { WebContentsView, dialog } = require('electron');
const path = require('node:path');
const config = require('./config');

const PARTITION = 'persist:main';
const PAGES_PRELOAD = path.join(__dirname, '..', 'preload', 'pages.js');

function tabPrefs() {
  return {
    partition: PARTITION,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    spellcheck: true,
    preload: PAGES_PRELOAD,
  };
}

/** Turn what was typed into the address bar into a URL (or a search). */
function resolveInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (!/\s/.test(s) && /^(https?|file|mate|view-source|about|data|chrome-extension):/i.test(s)) return s;
  if (/\s/.test(s)) return config.searchUrl(s);
  const hostish = /^(localhost|(\d{1,3}\.){3}\d{1,3}|([a-z0-9-]+\.)+[a-z][a-z0-9-]+)(:\d{1,5})?([/?#].*)?$/i;
  if (hostish.test(s)) {
    const host = s.split(/[/:?#]/)[0].toLowerCase();
    const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
                  /\.(local|lan|home|internal|test|localhost)$/.test(host);
    return (local ? 'http://' : 'https://') + s;
  }
  return config.searchUrl(s);
}

/** The blank new-tab page shows an empty address bar, whatever its exact URL form. */
function isNewTab(url) { return !url || url.startsWith('mate://newtab'); }

function errorPageUrl(url, code, desc) {
  const q = new URLSearchParams({ u: url, c: String(code), d: desc || '' });
  return 'mate://error/?' + q.toString();
}

class Tabs {
  /**
   * @param {object} o
   * @param {Electron.BrowserWindow} o.win
   * @param {object} o.stores  {history, bookmarks}
   * @param {Function} o.onChange   called (debounced) whenever tab state changes
   * @param {Function} o.onCreated  called with each new tab's webContents (shortcuts, menus)
   * @param {Function} o.onFound    found-in-page results for the active tab
   * @param {Function} o.onFullscreen  (bool)
   */
  constructor(o) {
    Object.assign(this, o);
    this.list = [];
    this.activeId = null;
    this.closed = [];
    this.rect = { x: 0, y: 0, width: 0, height: 0 };
    this.nextId = 1;
    this.pending = false;
  }

  get active() { return this.list.find((t) => t.id === this.activeId) || null; }
  byId(id) { return this.list.find((t) => t.id === id) || null; }
  byContents(wc) { return this.list.find((t) => t.wc === wc) || null; }

  changed() {
    if (this.pending) return;
    this.pending = true;
    setImmediate(() => { this.pending = false; this.onChange(this.snapshot()); });
  }

  /**
   * Open a tab. `adopt` is the options object Electron hands to a window-open
   * createWindow callback; adopting its webContents keeps window.opener working.
   */
  create(url, { background = false, afterId = null, adopt = null } = {}) {
    const view = adopt
      ? new WebContentsView({ webPreferences: adopt.webPreferences, webContents: adopt.webContents })
      : new WebContentsView({ webPreferences: tabPrefs() });
    view.setBackgroundColor('#ffffff');
    const tab = {
      id: this.nextId++,
      view,
      wc: view.webContents,
      title: 'New tab',
      url: url || '',
      favicon: '',
      loading: false,
      crashed: false,
      errorFor: '',
      audible: false,
    };
    const after = afterId ? this.list.findIndex((t) => t.id === afterId) : -1;
    if (after >= 0) {
      // like Chrome: tabs opened from a page go right after it (and after its earlier children)
      let i = after + 1;
      while (i < this.list.length && this.list[i].openerId === afterId) i++;
      tab.openerId = afterId;
      this.list.splice(i, 0, tab);
    } else {
      this.list.push(tab);
    }
    this.wire(tab);
    this.onCreated(tab.wc, tab);
    if (!adopt) tab.wc.loadURL(url || config.get().homepage).catch(() => { /* did-fail-load handles it */ });
    if (!background || !this.activeId) this.activate(tab.id);
    this.changed();
    return tab;
  }

  wire(tab) {
    const wc = tab.wc;
    const refresh = () => this.changed();

    wc.on('did-start-loading', () => { tab.loading = true; refresh(); });
    wc.on('did-stop-loading', () => { tab.loading = false; refresh(); });
    wc.on('page-title-updated', (_e, title) => {
      tab.title = title;
      this.stores.history.title(wc.getURL(), title);
      refresh();
    });
    wc.on('page-favicon-updated', (_e, icons) => { tab.favicon = icons[0] || ''; refresh(); });
    wc.on('did-navigate', (_e, url) => {
      tab.url = url;
      tab.crashed = false;
      if (!url.startsWith('mate://error/')) tab.errorFor = '';
      if (!url.startsWith('http')) tab.favicon = '';
      this.stores.history.visit(url, wc.getTitle());
      refresh();
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      tab.url = url;
      this.stores.history.visit(url, wc.getTitle());
      refresh();
    });
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      // -3 = ERR_ABORTED (user stopped, or a navigation replaced this one)
      if (!isMainFrame || code === -3 || url.startsWith('mate://error/')) return;
      tab.errorFor = url;
      wc.loadURL(errorPageUrl(url, code, desc));
    });
    wc.on('render-process-gone', (_e, details) => {
      if (details.reason === 'clean-exit' || this.quitting || wc.isDestroyed()) return;
      const url = tab.errorFor || tab.url;
      tab.loading = false;
      // loading a new URL starts a fresh renderer; the error page offers a reload
      setImmediate(() => {
        if (wc.isDestroyed()) return;
        tab.errorFor = url;
        wc.loadURL(errorPageUrl(url, 'crashed', `The page's process stopped (${details.reason}).`)).catch(() => {});
      });
      refresh();
    });
    const audio = () => setTimeout(() => {
      if (wc.isDestroyed()) return;
      tab.audible = wc.isCurrentlyAudible();
      refresh();
    }, 300);
    wc.on('media-started-playing', audio);
    wc.on('media-paused', audio);

    wc.on('found-in-page', (_e, result) => { if (tab.id === this.activeId) this.onFound(result); });
    wc.on('enter-html-full-screen', () => this.onFullscreen(true));
    wc.on('leave-html-full-screen', () => this.onFullscreen(false));

    wc.on('zoom-changed', (_e, dir) => this.zoom(dir === 'in' ? 1 : -1, tab));

    wc.on('will-prevent-unload', (e) => {
      const choice = dialog.showMessageBoxSync(this.win, {
        type: 'question',
        buttons: ['Leave', 'Stay'],
        defaultId: 1,
        cancelId: 1,
        message: 'Leave this page?',
        detail: 'Changes you made may not be saved.',
      });
      if (choice === 0) e.preventDefault();
    });

    wc.setWindowOpenHandler((details) => this.windowOpen(tab, details));
  }

  windowOpen(tab, { url, disposition }) {
    const from = tab.wc.getURL();
    const fromInternal = from.startsWith('mate:');
    const extToSelf = from.startsWith('chrome-extension:') && url.startsWith('chrome-extension:');
    if (url !== '' && !/^(https?|about|data|blob):/i.test(url) && !(fromInternal && url.startsWith('mate:')) && !extToSelf) {
      return { action: 'deny' };
    }
    if (disposition === 'new-window') {
      // a real popup (window.open with features): OAuth sign-ins etc. need opener intact
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 600, height: 720, autoHideMenuBar: true, parent: this.win,
          webPreferences: tabPrefs(),
        },
      };
    }
    return {
      action: 'allow',
      createWindow: (options) => {
        const t = this.create(url, { background: disposition === 'background-tab', afterId: tab.id, adopt: options });
        return t.wc;
      },
    };
  }

  activate(id) {
    const next = this.byId(id);
    if (!next) return;
    const prev = this.active;
    if (prev && prev !== next) {
      prev.wc.stopFindInPage('clearSelection');
      this.win.contentView.removeChildView(prev.view);
    }
    this.activeId = id;
    this.win.contentView.addChildView(next.view);
    next.view.setBounds(this.rect);
    this.onActivated?.(next);
    this.changed();
  }

  close(id) {
    const i = this.list.findIndex((t) => t.id === id);
    if (i < 0) return;
    const tab = this.list[i];
    const url = tab.errorFor || tab.wc.getURL();
    if (!isNewTab(url)) {
      this.closed.push({ url, index: i });
      if (this.closed.length > 25) this.closed.shift();
    }
    this.list.splice(i, 1);
    if (tab.id === this.activeId) {
      this.win.contentView.removeChildView(tab.view);
      this.activeId = null;
      const fallback = this.list[Math.min(i, this.list.length - 1)];
      if (fallback) this.activate(fallback.id);
    }
    if (!tab.wc.isDestroyed()) tab.wc.close();
    if (!this.list.length) this.create(config.get().homepage);
    this.changed();
  }

  reopenClosed() {
    const last = this.closed.pop();
    if (!last) return;
    const tab = this.create(last.url);
    const i = this.list.indexOf(tab);
    this.list.splice(i, 1);
    this.list.splice(Math.min(last.index, this.list.length), 0, tab);
    this.changed();
  }

  cycle(step) {
    if (this.list.length < 2) return;
    const i = this.list.findIndex((t) => t.id === this.activeId);
    const n = (i + step + this.list.length) % this.list.length;
    this.activate(this.list[n].id);
  }

  selectIndex(n) {
    const tab = n < 0 ? this.list[this.list.length - 1] : this.list[n];
    if (tab) this.activate(tab.id);
  }

  move(id, toIndex) {
    const i = this.list.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [tab] = this.list.splice(i, 1);
    this.list.splice(Math.max(0, Math.min(toIndex, this.list.length)), 0, tab);
    this.changed();
  }

  navigate(input, tab = this.active) {
    const url = resolveInput(input);
    if (!url || !tab) return;
    tab.errorFor = '';
    tab.wc.loadURL(url).catch(() => {});
  }

  reload(hard = false, tab = this.active) {
    if (!tab) return;
    if (tab.errorFor || tab.crashed) {
      const url = tab.errorFor;
      tab.errorFor = '';
      tab.crashed = false;
      tab.wc.loadURL(url).catch(() => {});
    } else if (hard) {
      tab.wc.reloadIgnoringCache();
    } else {
      tab.wc.reload();
    }
  }

  zoom(dir, tab = this.active) {
    if (!tab) return;
    const level = dir === 0 ? 0 : Math.max(-5, Math.min(5, tab.wc.getZoomLevel() + dir * 0.5));
    tab.wc.setZoomLevel(level);
    this.changed();
  }

  layout(rect) {
    this.rect = {
      x: Math.round(rect.x), y: Math.round(rect.y),
      width: Math.max(0, Math.round(rect.width)), height: Math.max(0, Math.round(rect.height)),
    };
    const t = this.active;
    if (t) t.view.setBounds(this.rect);
  }

  displayUrl(tab) {
    if (tab.errorFor) return tab.errorFor;
    const u = tab.wc.getURL() || tab.url;
    return isNewTab(u) ? '' : u;
  }

  snapshot() {
    const a = this.active;
    const nav = a ? a.wc.navigationHistory : null;
    const url = a ? this.displayUrl(a) : '';
    return {
      tabs: this.list.map((t) => ({
        id: t.id,
        title: t.crashed ? 'Tab crashed' : (t.title || this.displayUrl(t) || 'New tab'),
        url: this.displayUrl(t),
        favicon: t.favicon,
        loading: t.loading,
        audible: t.audible,
        muted: t.wc.isAudioMuted(),
        crashed: t.crashed,
      })),
      active: a ? {
        id: a.id,
        url,
        canBack: nav.canGoBack(),
        canForward: nav.canGoForward(),
        loading: a.loading,
        zoom: Math.round(a.wc.getZoomFactor() * 100),
        bookmarked: Boolean(url && this.stores.bookmarks.find(url)),
        crashed: a.crashed,
        secure: url.startsWith('https:') && !a.errorFor,
        internal: url.startsWith('mate:') || url === '',
      } : null,
    };
  }

  sessionUrls() {
    return this.list
      .map((t) => t.errorFor || t.wc.getURL() || t.url)
      .filter((u) => u && !u.startsWith('mate://error/'));
  }
}

module.exports = { Tabs, resolveInput, tabPrefs, isNewTab, PARTITION };
