'use strict';
// Browser extensions, loaded into the user's session (persist:main):
//  - Chrome Web Store: installed from the store page itself (its "Add to Chrome" button) or by
//    link/ID from mate://extensions. Updated automatically (electron-chrome-web-store).
//  - Firefox add-ons (addons.mozilla.org): "compatibility mode". The .xpi is downloaded, its
//    hash checked, Mozilla's webextension-polyfill added so `browser.*` works on Chromium, and
//    Firefox-only manifest bits converted or dropped. Not every add-on works.
//  - Unpacked folders (developers).
// chrome.* APIs that Electron lacks (tabs, action popups, context menus, …) come from
// electron-chrome-extensions. Nothing here is OS-specific: paths are built with path.join and
// downloads go through Electron's net stack.

const { app, dialog, session, webContents, BrowserWindow, nativeImage, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');

const WEBSTORE = 'https://chromewebstore.google.com';
const AMO_API = 'https://addons.mozilla.org/api/v5/addons/addon/';
const POLYFILL = 'mate-browser-polyfill.js';
const BG_WRAPPER = 'mate-browser-background.js';
const META = 'mate-browser.json';  // Chromium reserves names starting with "_"

// Firefox permissions Chromium doesn't know. menus = contextMenus there.
const FF_ONLY_PERMS = new Set(['browserSettings', 'captivePortal', 'dns', 'find', 'geckoProfiler', 'menus.overrideContext',
  'pkcs11', 'theme', 'userScripts', 'webRequestFilterResponse', 'webRequestFilterResponse.serviceWorkerScript', 'normandyAddonStudy',
  'telemetry', 'urlbar', 'mozillaAddons', 'activityLog', 'networkStatus']);

// Plain-language summary of what an extension can do, for the install prompt.
const PERM_TEXT = {
  '<all_urls>': 'Read and change all your data on all websites',
  tabs: 'Read your browsing history (tab addresses and titles)',
  history: 'Read and change your browsing history',
  bookmarks: 'Read and change your bookmarks',
  cookies: 'Read and change cookies, including sign-ins',
  webRequest: 'Watch your network requests',
  webRequestBlocking: 'Block or change your network requests',
  declarativeNetRequest: 'Block content on any page',
  downloads: 'Manage your downloads',
  clipboardRead: 'Read data you copy and paste',
  clipboardWrite: 'Change data you copy and paste',
  nativeMessaging: 'Talk to programs installed on this computer',
  notifications: 'Show notifications',
  scripting: 'Run code on pages it has access to',
  management: 'Manage your other extensions',
  proxy: 'Control the browser\'s proxy settings',
  privacy: 'Change privacy-related settings',
  debugger: 'Access the page debugger backend',
  geolocation: 'Know your location',
};

function extIdFromKey(keyB64) {
  const hex = crypto.createHash('sha256').update(Buffer.from(keyB64, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join('');
}

function cmpVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
}

/** Resolve "__MSG_name__" strings through the extension's default locale. */
function i18n(dir, manifest, value) {
  const s = String(value || '');
  const m = /^__MSG_(.+)__$/.exec(s);
  if (!m) return s;
  for (const loc of [manifest.default_locale, 'en', 'en_US'].filter(Boolean)) {
    const msgs = readJson(path.join(dir, '_locales', loc, 'messages.json'));
    if (!msgs) continue;
    const hit = Object.entries(msgs).find(([k]) => k.toLowerCase() === m[1].toLowerCase());
    if (hit) return hit[1].message;
  }
  return s;
}

function permissionLines(manifest) {
  const perms = [...(manifest.permissions || []), ...(manifest.host_permissions || []),
    ...((manifest.content_scripts || []).flatMap((c) => c.matches || []))];
  const out = new Set();
  let sites = 0;
  for (const p of perms) {
    if (typeof p !== 'string') continue;
    if (p === '<all_urls>' || /^\*:\/\/\*\/\*$/.test(p) || /^https?:\/\/\*\/\*$/.test(p)) out.add(PERM_TEXT['<all_urls>']);
    else if (PERM_TEXT[p]) out.add(PERM_TEXT[p]);
    else if (/:\/\//.test(p)) sites += 1;
  }
  if (sites && !out.has(PERM_TEXT['<all_urls>'])) out.add(`Read and change your data on ${sites} site pattern${sites > 1 ? 's' : ''}`);
  return [...out];
}

/** Largest icon ≤128px as a data: URL (for mate://extensions, which can't load crx:/file:). */
function iconData(dir, manifest) {
  const icons = manifest.icons || {};
  const sizes = Object.keys(icons).map(Number).filter((n) => n <= 128).sort((a, b) => b - a);
  const rel = sizes.length ? icons[sizes[0]] : Object.values(icons)[0];
  if (!rel) return '';
  const file = path.join(dir, String(rel).replace(/^\/+/, ''));
  if (!file.startsWith(dir + path.sep)) return '';
  const img = nativeImage.createFromPath(file);
  return img.isEmpty() ? '' : img.resize({ width: 48, height: 48 }).toDataURL();
}

/** Extract a zip buffer into dest, refusing paths that escape it (zip-slip). */
function unzipTo(buf, dest) {
  const AdmZip = require('adm-zip');
  const zip = new AdmZip(buf);
  const root = path.resolve(dest);
  for (const e of zip.getEntries()) {
    const target = path.resolve(root, e.entryName);
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error('The add-on file has an unsafe path in it.');
    if (e.isDirectory) { fs.mkdirSync(target, { recursive: true }); continue; }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, e.getData());
  }
}

/** Parse "https://chromewebstore.google.com/detail/name/<id>" or a bare ID. */
function parseChromeId(input) {
  const m = /(?:^|\/)([a-p]{32})(?:[/?#]|$)/.exec(String(input || '').trim());
  return m ? m[1] : null;
}

/** Parse "https://addons.mozilla.org/<lang>/firefox/addon/<slug>/" or a bare slug/id. */
function parseFirefoxSlug(input) {
  const s = String(input || '').trim();
  const m = /addons\.mozilla\.org\/(?:[\w-]+\/)?(?:firefox|android)\/addon\/([^/?#]+)/i.exec(s);
  if (m) return decodeURIComponent(m[1]);
  if (/^[\w.@{}-]{1,120}$/.test(s)) return s;
  return null;
}

/**
 * Convert a Firefox manifest for Chromium. Returns { manifest, notes, problems, bgWrapper }.
 * `problems` non-empty = can't be used.
 */
function convertFirefoxManifest(src) {
  const m = JSON.parse(JSON.stringify(src));
  const notes = [];
  const problems = [];
  delete m.browser_specific_settings;
  delete m.applications;
  if (m.sidebar_action) { delete m.sidebar_action; notes.push('Its sidebar panel is Firefox-only and was left out.'); }
  if (m.theme || m.theme_experiment) problems.push('It is a Firefox theme, not an extension.');
  if (m.experiment_apis) problems.push('It uses Firefox experiment APIs.');
  const fixPerms = (list) => {
    const out = [];
    for (const p of list || []) {
      if (p === 'menus') out.push('contextMenus');
      else if (FF_ONLY_PERMS.has(p)) notes.push(`Firefox-only permission "${p}" was dropped; that part won't work.`);
      else out.push(p);
    }
    return [...new Set(out)];
  };
  if (m.permissions) m.permissions = fixPerms(m.permissions);
  if (m.optional_permissions) m.optional_permissions = fixPerms(m.optional_permissions);
  let bgWrapper = null;
  const bg = m.background || null;
  if (m.manifest_version === 3 && bg) {
    if (bg.service_worker) {
      // fine as is
    } else if (Array.isArray(bg.scripts) && bg.scripts.length) {
      // Firefox MV3 runs background scripts as an event page; Chromium needs a service worker.
      bgWrapper = `importScripts(${[POLYFILL, ...bg.scripts].map((s) => JSON.stringify('/' + String(s).replace(/^\/+/, ''))).join(', ')});\n`;
      m.background = { service_worker: BG_WRAPPER };
      if (bg.type === 'module') problems.push('Its background script is an ES module, which compatibility mode cannot wrap.');
      notes.push('Its background script runs as a service worker here; code that needs a page (DOM) there will fail.');
    } else if (bg.page) {
      problems.push('Its background page (Manifest V3 + page) has no Chromium equivalent.');
    }
  } else if (m.manifest_version === 2 && bg && Array.isArray(bg.scripts)) {
    bg.scripts = [POLYFILL, ...bg.scripts.filter((s) => s !== POLYFILL)];
  }
  for (const cs of m.content_scripts || []) {
    if (Array.isArray(cs.js) && cs.js.length) cs.js = [POLYFILL, ...cs.js.filter((s) => s !== POLYFILL)];
  }
  if (m.manifest_version === 2) notes.push('It is a Manifest V2 add-on. Chromium has deprecated these; Mate Browser still runs them.');
  if (m.manifest_version !== 2 && m.manifest_version !== 3) problems.push(`Unknown manifest version ${m.manifest_version}.`);
  return { manifest: m, notes: [...new Set(notes)], problems, bgWrapper };
}

class Extensions {
  /** @param b the browser controller from main.js */
  constructor(b) {
    this.b = b;
    this.userData = app.getPath('userData');
    this.storeDir = path.join(this.userData, 'Extensions');
    this.ffDir = path.join(this.userData, 'Extensions-firefox');
    this.errors = new Map();        // path -> load error
    this.ready = false;
    this.busy = false;
    this.stateFile = path.join(this.userData, 'extensions-state.json');
    this.pending = new Map();       // id -> onInstalled details waiting for the extension to ask
  }

  get ses() { return this.b.ses; }

  /**
   * chrome.runtime.onInstalled emulation (Electron never fires it). Versions seen are kept in
   * extensions-state.json; a new ID means "install", a new version "update". The extension's
   * background context asks through src/preload/extshim.js.
   */
  setupInstalledShim() {
    this.ses.registerPreloadScript({ id: 'mate-ext-shim', type: 'frame', filePath: path.join(__dirname, '..', 'preload', 'extshim.js') });
    this.ses.registerPreloadScript({ id: 'mate-ext-shim-sw', type: 'service-worker', filePath: path.join(__dirname, '..', 'preload', 'extshim.js') });
    // ask: returns the pending details; ask again with done=true once the listeners ran
    const answer = (url, done) => {
      let id = '';
      try { const u = new URL(url); if (u.protocol === 'chrome-extension:') id = u.hostname; } catch { /* no */ }
      if (!id) return null;
      if (done === true) { this.pending.delete(id); return null; }
      return this.pending.get(id) || null;
    };
    ipcMain.handle('mate-ext:installed', (e, done) => (e.sender.session === this.ses && e.senderFrame ? answer(e.senderFrame.url, done) : null));
    this.ses.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
      if (runningStatus !== 'starting') return;
      const sw = this.ses.serviceWorkers.getWorkerFromVersionID(versionId);
      if (!sw || !sw.scope.startsWith('chrome-extension://')) return;
      try { sw.ipc.removeHandler('mate-ext:installed'); } catch { /* none yet */ }
      sw.ipc.handle('mate-ext:installed', (_e, done) => answer(sw.scope, done));
    });
  }

  noteInstalled(ext) {
    const st = readJson(this.stateFile) || {};
    const prev = st[ext.id];
    if (prev === ext.version) return;
    this.pending.set(ext.id, prev ? { reason: 'update', previousVersion: prev } : { reason: 'install' });
    st[ext.id] = ext.version;
    try { fs.writeFileSync(this.stateFile, JSON.stringify(st, null, 1)); } catch { /* best effort */ }
  }

  forgetInstalled(id) {
    const st = readJson(this.stateFile) || {};
    if (!(id in st)) return;
    delete st[id];
    try { fs.writeFileSync(this.stateFile, JSON.stringify(st, null, 1)); } catch { /* best effort */ }
  }
  get sx() { return this.ses.extensions || this.ses; }
  cfg() { return { autoUpdate: true, disabled: [], unpacked: [], ...(config.get().extensions || {}) }; }

  async init() {
    const { ElectronChromeExtensions } = require('electron-chrome-extensions');
    const cws = require('electron-chrome-web-store');
    this.cws = cws;
    const b = this.b;
    this.api = new ElectronChromeExtensions({
      session: this.ses,
      createTab: async (d) => {
        const t = b.tabs.create(d.url || config.get().homepage, { background: d.active === false });
        return [t.wc, b.win];
      },
      // chrome.tabs.update({active}) from an extension. The library also calls this on its own
      // when a tab is added while it thinks no tab is active; that must not switch tabs.
      selectTab: (wc) => {
        if (this.adding) return;
        const t = b.tabs.byContents(wc);
        if (t && t !== b.tabs.active) b.tabs.activate(t.id);
      },
      // chrome.tabs.remove from an extension. The library also calls this when a tab's page is
      // destroyed (e.g. while quitting); closing then would reopen a new tab and keep the app alive.
      removeTab: (wc) => {
        if (b.tabs.quitting || wc.isDestroyed()) return;
        const t = b.tabs.byContents(wc);
        if (t) b.tabs.close(t.id);
      },
      createWindow: async (d) => {
        const urls = [].concat(d.url || []);
        if (d.type === 'popup' || d.type === 'panel') {
          // e.g. a password manager's unlock window: a small real window in the same session
          const w = new BrowserWindow({
            width: d.width || 420, height: d.height || 600, autoHideMenuBar: true, parent: b.win,
            webPreferences: { partition: 'persist:main', sandbox: true, contextIsolation: true },
          });
          if (urls[0]) w.loadURL(urls[0]);
          return w;
        }
        (urls.length ? urls : [config.get().homepage]).forEach((u) => b.tabs.create(u));
        return b.win;
      },
      removeWindow: (w) => { if (w && w !== b.win && !w.isDestroyed()) w.close(); },
      requestPermissions: async (ext, perms) => {
        const lines = permissionLines({ permissions: perms.permissions || [], host_permissions: perms.origins || [] });
        const { response } = await dialog.showMessageBox(b.win, {
          type: 'question', buttons: ['Allow', 'Deny'], defaultId: 1, cancelId: 1,
          message: `"${ext.name}" asks for more access`,
          detail: (lines.length ? lines : [...(perms.permissions || []), ...(perms.origins || [])]).map((l) => '• ' + l).join('\n'),
        });
        return response === 0;
      },
    });
    this.setupInstalledShim();
    // toolbar icons are fetched from the browser UI's own (default) session
    ElectronChromeExtensions.handleCRXProtocol(session.defaultSession);

    await cws.installChromeWebStore({
      session: this.ses,
      extensionsPath: this.storeDir,
      loadExtensions: false,          // we load them ourselves, so disabled ones stay off
      autoUpdate: this.cfg().autoUpdate,
      beforeInstall: (d) => this.confirmStoreInstall(d),
    });

    this.sx.on('extension-loaded', (_e, ext) => { this.noteInstalled(ext); this.startWorker(ext); this.changed(); });
    this.sx.on('extension-unloaded', () => this.changed());
    await this.loadAll();
    this.ready = true;
    this.changed();
  }

  changed() {
    this.b.send('ext:changed');
    this.b.notifyPages('extensions');
  }

  startWorker(ext) {
    const mv3 = ext.manifest && ext.manifest.manifest_version === 3 && ext.manifest.background && ext.manifest.background.service_worker;
    if (mv3) this.ses.serviceWorkers.startWorkerForScope(`chrome-extension://${ext.id}`).catch(() => {});
  }

  // ---- tabs -------------------------------------------------------------
  addTab(wc) {
    if (!this.api) return;
    this.adding = true;
    try { this.api.addTab(wc, this.b.win); } finally { this.adding = false; }
    // keep the library's idea of the active tab in line with ours
    const a = this.b.tabs && this.b.tabs.active;
    if (a && a.wc !== wc && !a.wc.isDestroyed()) this.api.selectTab(a.wc);
  }
  selectTab(wc) { if (this.api && !wc.isDestroyed()) this.api.selectTab(wc); }
  contextItems(wc, params) {
    if (!this.api) return [];
    try { return this.api.getContextMenuItems(wc, params); } catch { return []; }
  }

  // ---- discovery ----------------------------------------------------------
  /** Every installed extension on disk: { key, id, path, source, manifest }. */
  discover() {
    const out = [];
    // Chrome Web Store: Extensions/<id>/<version>_<n>/
    for (const id of safeReaddir(this.storeDir)) {
      if (!/^[a-p]{32}$/.test(id)) continue;
      let best = null;
      for (const v of safeReaddir(path.join(this.storeDir, id))) {
        const dir = path.join(this.storeDir, id, v);
        const man = readJson(path.join(dir, 'manifest.json'));
        if (man && (!best || cmpVersions(man.version, best.manifest.version) > 0)) best = { dir, manifest: man };
      }
      if (best) out.push({ key: id, id, path: best.dir, source: 'chrome', manifest: best.manifest });
    }
    // Firefox (converted): Extensions-firefox/<folder>/
    for (const f of safeReaddir(this.ffDir)) {
      if (f.startsWith('.')) continue;
      const dir = path.join(this.ffDir, f);
      const man = readJson(path.join(dir, 'manifest.json'));
      if (!man || !man.key) continue;
      const id = extIdFromKey(man.key);
      out.push({ key: id, id, path: dir, source: 'firefox', manifest: man, meta: readJson(path.join(dir, META)) || {} });
    }
    // unpacked folders: keyed by path (their ID is a hash of the path, which differs per OS)
    for (const dir of this.cfg().unpacked) {
      const man = readJson(path.join(dir, 'manifest.json'));
      out.push({ key: dir, id: null, path: dir, source: 'unpacked', manifest: man || { name: path.basename(dir), version: '?' }, missing: !man });
    }
    return out;
  }

  async loadAll() {
    const disabled = new Set(this.cfg().disabled);
    for (const e of this.discover()) {
      if (disabled.has(e.key) || e.missing) continue;
      await this.loadPath(e.path);
    }
  }

  async loadPath(dir) {
    try {
      const ext = await this.sx.loadExtension(dir);
      this.errors.delete(dir);
      return ext;
    } catch (err) {
      this.errors.set(dir, err.message);
      console.error('extensions: could not load', dir + ':', err.message);
      return null;
    }
  }

  loadedFor(e) {
    const all = this.sx.getAllExtensions();
    return all.find((x) => (e.id ? x.id === e.id : path.resolve(x.path) === path.resolve(e.path))) || null;
  }

  /** For mate://extensions. */
  list() {
    const disabled = new Set(this.cfg().disabled);
    return this.discover().map((e) => {
      const loaded = this.loadedFor(e);
      const m = e.manifest;
      const name = loaded ? loaded.name : i18n(e.path, m, m.name);
      const opts = (m.options_ui && m.options_ui.page) || m.options_page || '';
      return {
        key: e.key,
        id: loaded ? loaded.id : e.id,
        source: e.source,
        name,
        version: m.version,
        description: i18n(e.path, m, m.description).slice(0, 300),
        enabled: !disabled.has(e.key),
        loaded: Boolean(loaded),
        error: e.missing ? 'The folder is gone.' : (this.errors.get(e.path) || ''),
        mv: m.manifest_version,
        options: Boolean(opts && loaded),
        icon: iconData(e.path, m),
        permissions: permissionLines(m),
        path: e.path,
        homepage: e.source === 'chrome' ? `${WEBSTORE}/detail/${e.id}` : (e.meta && e.meta.url) || m.homepage_url || '',
        notes: (e.meta && e.meta.notes) || [],
      };
    });
  }

  find(key) { return this.discover().find((e) => e.key === key) || null; }

  // ---- actions ------------------------------------------------------------
  async setEnabled(key, on) {
    const e = this.find(key);
    if (!e) return { ok: false, error: 'Not installed.' };
    const disabled = new Set(this.cfg().disabled);
    if (on) disabled.delete(key); else disabled.add(key);
    config.update({ extensions: { disabled: [...disabled] } });
    const loaded = this.loadedFor(e);
    if (!on && loaded) this.sx.removeExtension(loaded.id);
    if (on && !loaded) await this.loadPath(e.path);
    this.changed();
    const err = this.errors.get(e.path);
    return err && on ? { ok: false, error: err } : { ok: true };
  }

  async remove(key) {
    const e = this.find(key);
    if (!e) return { ok: false, error: 'Not installed.' };
    const { response } = await dialog.showMessageBox(this.b.win, {
      type: 'question', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Remove "${i18n(e.path, e.manifest, e.manifest.name)}"?`,
      detail: e.source === 'unpacked' ? 'The folder itself is not deleted.' : 'Its settings and data inside the browser are removed too.',
    });
    if (response !== 0) return { ok: false, cancelled: true };
    const loaded = this.loadedFor(e);
    if (loaded) this.sx.removeExtension(loaded.id);
    if (e.source === 'chrome') fs.rmSync(path.join(this.storeDir, e.id), { recursive: true, force: true });
    else if (e.source === 'firefox') fs.rmSync(e.path, { recursive: true, force: true });
    const c = this.cfg();
    config.update({ extensions: {
      unpacked: c.unpacked.filter((p) => p !== e.path),
      disabled: c.disabled.filter((k) => k !== key),
    } });
    if (loaded) await this.ses.clearStorageData({ origin: `chrome-extension://${loaded.id}` }).catch(() => {});
    if (loaded) this.forgetInstalled(loaded.id);
    this.changed();
    return { ok: true };
  }

  openOptions(key) {
    const e = this.find(key);
    const loaded = e && this.loadedFor(e);
    if (!loaded) return { ok: false, error: 'Turn it on first.' };
    const m = loaded.manifest;
    const page = (m.options_ui && m.options_ui.page) || m.options_page;
    if (!page) return { ok: false, error: 'It has no options page.' };
    this.b.tabs.create(`chrome-extension://${loaded.id}/${String(page).replace(/^\/+/, '')}`);
    return { ok: true };
  }

  /** The prompt shown before a Chrome Web Store install (from the store page or by link/ID). */
  async confirmStoreInstall({ localizedName, manifest, icon, frame }) {
    // an agent Space may never install anything
    try {
      const wc = frame && webContents.fromFrame(frame);
      if (wc && this.b.spaces && this.b.spaces.owns(wc)) return { action: 'deny' };
    } catch { /* frame gone */ }
    const ok = await this.confirm(localizedName || manifest.name, manifest, [], icon);
    return { action: ok ? 'allow' : 'deny' };
  }

  async confirm(name, manifest, notes, icon) {
    const lines = permissionLines(manifest);
    const detail = [
      lines.length ? 'It can:\n' + lines.map((l) => '• ' + l).join('\n') : 'It asks for no special permissions.',
      notes.length ? '\nCompatibility mode:\n' + notes.map((l) => '• ' + l).join('\n') : '',
      '\nExtensions also run in agent Spaces (they share your session).',
    ].join('\n');
    const opts = {
      type: 'question', buttons: ['Add extension', 'Cancel'], defaultId: 1, cancelId: 1,
      message: `Add "${name}"?`, detail,
    };
    if (icon && !icon.isEmpty()) opts.icon = icon;
    const { response } = await dialog.showMessageBox(this.b.win, opts);
    return response === 0;
  }

  async guard(fn) {
    if (this.busy) return { ok: false, error: 'Another install is still running.' };
    this.busy = true;
    try { return await fn(); } catch (err) { return { ok: false, error: err.message }; } finally { this.busy = false; }
  }

  /** Install from the Chrome Web Store by link or ID (the store page's own button also works). */
  installChrome(input) {
    return this.guard(async () => {
      const id = parseChromeId(input);
      if (!id) return { ok: false, error: 'That isn\'t a Chrome Web Store link or extension ID.' };
      if (this.sx.getExtension(id) || this.find(id)) return { ok: false, error: 'It is already installed.' };
      const dir = await this.cws.downloadExtension(id, this.storeDir);
      const man = readJson(path.join(dir, 'manifest.json')) || {};
      const name = i18n(dir, man, man.name) || id;
      if (!(await this.confirm(name, man, []))) {
        fs.rmSync(path.join(this.storeDir, id), { recursive: true, force: true });
        return { ok: false, cancelled: true };
      }
      const ext = await this.loadPath(dir);
      return ext ? { ok: true, name: ext.name } : { ok: false, error: this.errors.get(dir) };
    });
  }

  /** Install a Firefox add-on from addons.mozilla.org (compatibility mode). */
  installFirefox(input) {
    return this.guard(async () => {
      const slug = parseFirefoxSlug(input);
      if (!slug) return { ok: false, error: 'That isn\'t an addons.mozilla.org link.' };
      const info = await fetchJson(`${AMO_API}${encodeURIComponent(slug)}/?lang=en-US`);
      if (info.type !== 'extension') return { ok: false, error: `That is a Firefox ${info.type || 'item'}, not an extension.` };
      const file = info.current_version && info.current_version.file;
      if (!file || !file.url) return { ok: false, error: 'addons.mozilla.org has no download for it.' };
      const name = typeof info.name === 'string' ? info.name : (info.name && (info.name['en-US'] || Object.values(info.name)[0])) || slug;
      const r = await this.b.ses.fetch(file.url);
      if (!r.ok) return { ok: false, error: `Download failed (HTTP ${r.status}).` };
      const buf = Buffer.from(await r.arrayBuffer());
      const [algo, want] = String(file.hash || '').split(':');
      if (!want || crypto.createHash(algo || 'sha256').update(buf).digest('hex') !== want) {
        return { ok: false, error: 'The download didn\'t match its published hash.' };
      }
      return this.installFirefoxXpi(buf, { slug: info.slug || slug, guid: info.guid, name, url: info.url, version: info.current_version.version });
    });
  }

  /** Shared by installFirefox and tests: unpack, convert, confirm, load. */
  async installFirefoxXpi(buf, meta) {
    fs.mkdirSync(this.ffDir, { recursive: true });
    const tmp = fs.mkdtempSync(path.join(this.ffDir, '.new-'));
    try {
      try { unzipTo(buf, tmp); } catch (err) { return { ok: false, error: err.message }; }
      const src = readJson(path.join(tmp, 'manifest.json'));
      if (!src) return { ok: false, error: 'The add-on has no readable manifest.json.' };
      const conv = convertFirefoxManifest(src);
      if (conv.problems.length) return { ok: false, error: 'It can\'t run here: ' + conv.problems.join(' ') };
      const folder = String(meta.guid || meta.slug).replace(/[^\w.@-]/g, '_').slice(0, 100) || 'addon';
      const dest = path.join(this.ffDir, folder);
      const old = readJson(path.join(dest, 'manifest.json'));
      // keep the extension's ID (and so its data) across updates
      conv.manifest.key = (old && old.key) || crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
        .publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
      const id = extIdFromKey(conv.manifest.key);
      const name = i18n(tmp, src, src.name) || meta.name;
      if (!(await this.confirm(name, conv.manifest, conv.notes))) return { ok: false, cancelled: true };

      const polyfill = fs.readFileSync(require.resolve('webextension-polyfill/dist/browser-polyfill.min.js'), 'utf8');
      fs.writeFileSync(path.join(tmp, POLYFILL),
        polyfill.replace(/\n\/\/# sourceMappingURL=.*$/m, '') +
        '\n;(function(){var b=globalThis.browser;if(b&&b.contextMenus&&!b.menus)b.menus=b.contextMenus;})();\n');
      if (conv.bgWrapper) fs.writeFileSync(path.join(tmp, BG_WRAPPER), conv.bgWrapper);
      injectPolyfillIntoPages(tmp);
      fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(conv.manifest, null, 2));
      fs.writeFileSync(path.join(tmp, META), JSON.stringify({ ...meta, notes: conv.notes, installed: new Date().toISOString() }, null, 2));

      if (this.sx.getExtension(id)) this.sx.removeExtension(id);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(tmp, dest);
      const disabled = this.cfg().disabled;
      if (disabled.includes(id)) config.update({ extensions: { disabled: disabled.filter((k) => k !== id) } });
      const ext = await this.loadPath(dest);
      this.changed();
      return ext ? { ok: true, name: ext.name, notes: conv.notes } : { ok: false, error: this.errors.get(dest) };
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  async addUnpacked(dir) {
    const man = readJson(path.join(dir, 'manifest.json'));
    if (!man) return { ok: false, error: 'That folder has no manifest.json.' };
    const c = this.cfg();
    if (!c.unpacked.includes(dir)) config.update({ extensions: { unpacked: [...c.unpacked, dir] } });
    const ext = await this.loadPath(dir);
    this.changed();
    return ext ? { ok: true, name: ext.name } : { ok: false, error: this.errors.get(dir) };
  }

  /** Chrome: ask the store now. Firefox: compare with addons.mozilla.org and reinstall newer ones. */
  checkUpdates() {
    return this.guard(async () => {
      await this.cws.updateExtensions(this.ses).catch(() => {});
      const updated = [];
      for (const e of this.discover().filter((x) => x.source === 'firefox' && x.meta && x.meta.slug)) {
        try {
          const info = await fetchJson(`${AMO_API}${encodeURIComponent(e.meta.slug)}/?lang=en-US`);
          const v = info.current_version && info.current_version.version;
          if (v && cmpVersions(v, e.meta.version || e.manifest.version) > 0) updated.push({ name: e.meta.name, version: v, slug: e.meta.slug });
        } catch { /* offline or gone */ }
      }
      this.changed();
      return { ok: true, firefoxUpdates: updated };
    });
  }
}

/** Add the polyfill before the first script of every extension page (popup, options, …). */
function injectPolyfillIntoPages(root) {
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (ent.name !== '_locales') walk(p); continue; }
      if (!/\.html?$/i.test(ent.name)) continue;
      const html = fs.readFileSync(p, 'utf8');
      if (html.includes(POLYFILL)) continue;
      const tag = `<script src="/${POLYFILL}"></script>`;
      const at = html.search(/<script\b/i);
      const out = at >= 0 ? html.slice(0, at) + tag + html.slice(at)
        : (/<\/head>/i.test(html) ? html.replace(/<\/head>/i, tag + '</head>') : tag + html);
      fs.writeFileSync(p, out);
    }
  };
  walk(root);
}

async function fetchJson(url) {
  const { net } = require('electron');
  const r = await net.fetch(url, { headers: { accept: 'application/json' } });
  if (r.status === 404) throw new Error('addons.mozilla.org doesn\'t know that add-on.');
  if (!r.ok) throw new Error(`addons.mozilla.org answered HTTP ${r.status}.`);
  return r.json();
}

function safeReaddir(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

module.exports = { Extensions, convertFirefoxManifest, parseChromeId, parseFirefoxSlug, extIdFromKey, permissionLines };
