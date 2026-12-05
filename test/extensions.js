'use strict';
// Extensions test: throwaway profile, a local test site, synthetic extensions (unpacked MV3 with
// action popup + context menu + content script, Firefox MV2 and MV3 add-ons as .xpi), the
// mate://extensions page, the toolbar buttons, enable/disable/remove.
//   bin/matebrowser-extensions-test      REAL=1 also installs a real Chrome Web Store extension
//                                         and a real addons.mozilla.org add-on over the network.
const { app, dialog } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const OUT = process.env.SMOKE_OUT || path.join(os.homedir(), '.cache', 'matebrowser-dev');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-ext-'));
process.env.XDG_CONFIG_HOME = tmp;
process.env.MATEBROWSER_SOCK = path.join(tmp, 'mb.sock');
process.env.MATEBROWSER_NO_WELCOME = '1';
app.setPath('userData', path.join(tmp, 'matebrowser'));
fs.mkdirSync(OUT, { recursive: true });

// every confirm dialog answers "yes" (Add extension / Remove), and we count them
let dialogs = [];
dialog.showMessageBox = async (_w, o) => { dialogs.push(o || _w); return { response: 0 }; };

const b = require('../src/main/main.js');
const X = require('../src/main/extensions.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') { results.push({ ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); }
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(step); }
  return null;
}
const chromeJs = (code) => b.win.webContents.executeJavaScript(code);

// ---- fixtures ------------------------------------------------------------
const site = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><title>t</title><h1>Test page ${req.url}</h1>`);
});

const PNG = require('electron').nativeImage.createFromBitmap(Buffer.alloc(32 * 32 * 4, 0xc0), { width: 32, height: 32 }).toPNG();

function writeExt(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), typeof c === 'string' || Buffer.isBuffer(c) ? c : JSON.stringify(c));
  }
}

const unpackedDir = path.join(tmp, 'my-ext');
writeExt(unpackedDir, {
  'manifest.json': {
    manifest_version: 3, name: 'Test Helper', version: '1.2.3', description: 'unpacked test',
    permissions: ['contextMenus', 'tabs', 'storage'],
    background: { service_worker: 'sw.js' },
    action: { default_title: 'Test Helper', default_popup: 'popup.html', default_icon: { 16: 'i.png', 32: 'i.png' } },
    icons: { 48: 'i.png' },
    options_page: 'options.html',
    content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['cs.js'] }],
  },
  'i.png': PNG,
  'sw.js': `chrome.runtime.onInstalled.addListener(() => chrome.contextMenus.create({ id: 'tm', title: 'Test menu item', contexts: ['page'] }));
            chrome.action.setBadgeText({ text: '7' });
            chrome.runtime.onInstalled.addListener((d) => chrome.storage.local.set({ installed: d.reason }));
`,
  'cs.js': `document.documentElement.dataset.helper = 'on';`,
  'popup.html': '<!doctype html><body>popup<script src="popup.js"></script></body>',
  'popup.js': `document.title = 'popup-ok';`,
  'options.html': '<!doctype html><title>opts</title><body>options</body>',
});

function xpi(files) {
  const AdmZip = require('adm-zip');
  const z = new AdmZip();
  for (const [f, c] of Object.entries(files)) z.addFile(f, Buffer.from(typeof c === 'string' ? c : JSON.stringify(c)));
  return z.toBuffer();
}
// Firefox MV2 add-on that uses the promise-based browser.* API on both sides
const foxTwo = (version) => xpi({
  'manifest.json': {
    manifest_version: 2, name: 'Fox Two', version, permissions: ['menus', 'storage', 'theme'],
    browser_specific_settings: { gecko: { id: 'foxtwo@example.org' } },
    background: { scripts: ['bg.js'] },
    content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['cs.js'] }],
    browser_action: { default_title: 'Fox Two', default_popup: 'p.html' },
  },
  'bg.js': `browser.runtime.onMessage.addListener((m) => browser.storage.local.set({ seen: m.n }).then(() => 'pong-' + m.n));
            browser.runtime.onInstalled.addListener((d) => browser.storage.local.set({ installed: d.reason + (d.previousVersion ? ':' + d.previousVersion : '') }));`,
  'cs.js': `browser.runtime.sendMessage({ n: 2 }).then((r) => { document.documentElement.dataset.fox2 = r; });`,
  'p.html': '<!doctype html><script src="p.js"></script>',
  'p.js': `document.title = typeof browser.runtime.getURL;`,
});
const ffMv2 = foxTwo('2.0');
// Firefox MV3 add-on with background.scripts (event page) -> service worker wrapper
const ffMv3 = xpi({
  'manifest.json': {
    manifest_version: 3, name: 'Fox Three', version: '3.0', permissions: ['storage'],
    browser_specific_settings: { gecko: { id: 'foxthree@example.org' } },
    background: { scripts: ['bg.js'] },
    content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['cs.js'] }],
  },
  'bg.js': `browser.runtime.onMessage.addListener(async (m) => 'pong3-' + m.n);`,
  'cs.js': `browser.runtime.sendMessage({ n: 3 }).then((r) => { document.documentElement.dataset.fox3 = r; });`,
});
const ffBad = xpi({ 'manifest.json': { manifest_version: 3, name: 'Bad', version: '1', background: { page: 'bg.html' } } });
const ffSlip = (() => {
  const AdmZip = require('adm-zip');
  const z = new AdmZip();
  z.addFile('manifest.json', Buffer.from('{"manifest_version":2,"name":"s","version":"1"}'));
  z.addFile('x', Buffer.from('evil'));
  z.getEntries()[1].entryName = '../../escape.txt';
  return z.toBuffer();
})();

async function freshTab(url) {
  const t = b.tabs.create(url);
  await until(() => !t.wc.isLoading() && t.wc.getURL().startsWith(url));
  await sleep(400);
  return t;
}
const ds = (t, k) => t.wc.executeJavaScript(`document.documentElement.dataset.${k} || ''`);

app.whenReady().then(async () => {
  try {
    await new Promise((r) => site.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${site.address().port}/`;
    await until(() => b.win && b.tabs && b.tabs.active && b.ext && b.ext.ready);
    check('extension system ready', b.ext && b.ext.ready);

    // --- parsing helpers
    const id = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';
    check('parse CWS link', X.parseChromeId(`https://chromewebstore.google.com/detail/dark-reader/${id}?hl=en`) === id);
    check('parse CWS id', X.parseChromeId(id) === id && X.parseChromeId('https://example.com/x') === null);
    check('parse AMO link', X.parseFirefoxSlug('https://addons.mozilla.org/en-US/firefox/addon/ublock-origin/?utm=1') === 'ublock-origin');
    check('reject non-AMO link', X.parseFirefoxSlug('https://evil.example/firefox/addon/x') === null);

    // --- unpacked MV3
    const r1 = await b.ext.addUnpacked(unpackedDir);
    check('unpacked loads', r1.ok, JSON.stringify(r1));
    let list = b.ext.list();
    const me = list.find((e) => e.source === 'unpacked');
    check('listed with name/version/icon', me && me.name === 'Test Helper' && me.version === '1.2.3' && me.icon.startsWith('data:image/png'));
    check('permissions described', me && me.permissions.some((p) => /history/.test(p)), me && me.permissions.join('|'));
    const t1 = await freshTab(base + 'a');
    check('content script runs in a tab', (await until(() => ds(t1, 'helper'))) === 'on');

    const btn = await until(() => chromeJs(`(() => { const e = document.querySelector('#ext-actions .ext'); return e && !e.classList.contains('no-icon') && e.style.backgroundImage ? e.title : ''; })()`));
    check('toolbar button with icon', btn === 'Test Helper', String(btn));
    const badge = await until(() => chromeJs(`(document.querySelector('#ext-actions .ext .badge') || {}).textContent`));
    check('toolbar badge', badge === '7', String(badge));

    const popupP = new Promise((r) => b.ext.api.once('browser-action-popup-created', r));
    await chromeJs(`document.querySelector('#ext-actions .ext').click()`);
    const popup = await Promise.race([popupP, sleep(8000).then(() => null)]);
    const ptitle = popup && await until(() => popup.browserWindow && popup.browserWindow.webContents.getTitle() === 'popup-ok' && 'popup-ok');
    check('action popup opens', ptitle === 'popup-ok');
    if (popup && popup.browserWindow) {
      fs.writeFileSync(path.join(OUT, 'ext-popup.png'), (await popup.browserWindow.webContents.capturePage()).toPNG());
      popup.destroy();
    }

    const items = b.ext.contextItems(t1.wc, { pageURL: t1.wc.getURL(), frameURL: '', linkURL: '', srcURL: '', mediaType: 'none', selectionText: '', isEditable: false, editFlags: {} });
    check('context menu item', items.some((i) => /Test menu item/.test(i.label)), items.map((i) => i.label).join('|'));

    // chrome.tabs sees the user's tabs (not Spaces); options page opens as a tab
    const before = b.tabs.list.length;
    b.ext.openOptions(me.key);
    const optTab = await until(() => b.tabs.list.length > before && b.tabs.active.wc.getURL().includes('/options.html') && b.tabs.active);
    check('options page opens in a tab', optTab);
    if (optTab) {
      await until(() => !optTab.wc.isLoading());
      const inst = await optTab.wc.executeJavaScript('chrome.storage.local.get(null).then((o) => o.installed)');
      check('onInstalled fired once with reason install', inst === 'install', String(inst));
      const n = await optTab.wc.executeJavaScript('chrome.tabs.query({}).then((t) => t.length)');
      check('chrome.tabs.query sees user tabs', n === b.tabs.list.length, `${n} vs ${b.tabs.list.length}`);
      b.tabs.close(optTab.id);
    }

    // disable / enable
    let r = await b.ext.setEnabled(me.key, false);
    check('disable', r.ok && !b.ext.list().find((e) => e.key === me.key).loaded);
    const t2 = await freshTab(base + 'b');
    check('disabled: no content script', (await ds(t2, 'helper')) === '');
    check('disabled: toolbar button gone', await until(() => chromeJs(`document.querySelectorAll('#ext-actions .ext').length === 0`)));
    r = await b.ext.setEnabled(me.key, true);
    check('enable again', r.ok && b.ext.list().find((e) => e.key === me.key).loaded);

    // --- Firefox add-ons
    dialogs = [];
    const f2 = await b.ext.installFirefoxXpi(ffMv2, { slug: 'fox-two', guid: 'foxtwo@example.org', name: 'Fox Two', version: '2.0' });
    check('Firefox MV2 installs', f2.ok, JSON.stringify(f2));
    check('install asked first, with notes', dialogs.length === 1 && /Fox Two/.test(dialogs[0].message) && /theme/.test(dialogs[0].detail));
    const f3 = await b.ext.installFirefoxXpi(ffMv3, { slug: 'fox-three', guid: 'foxthree@example.org', name: 'Fox Three', version: '3.0' });
    check('Firefox MV3 (background.scripts) installs', f3.ok, JSON.stringify(f3));
    const t3 = await freshTab(base + 'c');
    check('Firefox MV2: browser.* promises across content script/background', (await until(() => ds(t3, 'fox2'))) === 'pong-2');
    check('Firefox MV3: service-worker wrapper works', (await until(() => ds(t3, 'fox3'))) === 'pong3-3');
    const fx = b.ext.list().find((e) => e.name === 'Fox Two');
    const man = JSON.parse(fs.readFileSync(path.join(fx.path, 'manifest.json'), 'utf8'));
    check('manifest converted', !man.browser_specific_settings && man.permissions.includes('contextMenus') && !man.permissions.includes('theme') && man.background.scripts[0] === 'mate-browser-polyfill.js');
    check('Firefox add-on has a stable key-based ID', fx.id === X.extIdFromKey(man.key));
    const again = await b.ext.installFirefoxXpi(foxTwo('2.1'), { slug: 'fox-two', guid: 'foxtwo@example.org', name: 'Fox Two', version: '2.1' });
    check('reinstall keeps the ID', again.ok && b.ext.list().find((e) => e.name === 'Fox Two').id === fx.id);
    const pg = await freshTab(`chrome-extension://${fx.id}/p.html`);
    const inst2 = await until(() => pg.wc.executeJavaScript('chrome.storage.local.get(null).then((o) => o.installed)'), 5000);
    check('MV2 onInstalled: update with previous version', inst2 === 'update:2.0', String(inst2));
    b.tabs.close(pg.id);
    const bad = await b.ext.installFirefoxXpi(ffBad, { slug: 'bad', name: 'Bad' });
    check('incompatible add-on refused with a reason', !bad.ok && /background page/.test(bad.error), bad.error);
    const slip = await b.ext.installFirefoxXpi(ffSlip, { slug: 'slip', name: 'slip' });
    check('zip-slip refused', !slip.ok && !fs.existsSync(path.join(tmp, 'matebrowser', 'escape.txt')), slip.error || '');
    check('no leftover temp dirs', fs.readdirSync(b.ext.ffDir).filter((f) => f.startsWith('.new-')).length === 0);

    // --- agent Spaces can't install from the store page
    const space = b.spaces.create({ name: 'ext-test' });
    const swc = space.wc || (space.win && space.win.webContents);
    await swc.loadURL(base + 'space');
    dialogs = [];
    const deny = await b.ext.confirmStoreInstall({ localizedName: 'x', manifest: {}, frame: swc.mainFrame });
    check('install from an agent Space is denied, no prompt', deny.action === 'deny' && dialogs.length === 0);
    b.spaces.close(space.id);

    // --- mate://extensions page
    const pt = await freshTab('mate://extensions/');
    const rows = await until(() => pt.wc.executeJavaScript(`document.querySelectorAll('.ext-item').length`).then((n) => n >= 3 && n));
    check('mate://extensions lists them', rows === 3, String(rows));
    const ff = await pt.wc.executeJavaScript(`document.querySelectorAll('.tag.ff').length`);
    check('Firefox ones are tagged', ff >= 2, String(ff));
    fs.writeFileSync(path.join(OUT, 'ext-page.png'), (await pt.wc.capturePage()).toPNG());
    fs.writeFileSync(path.join(OUT, 'ext-chrome.png'), (await b.win.webContents.capturePage()).toPNG());
    const web = await t1.wc.executeJavaScript(`typeof window.matePages`);
    check('web pages have no extensions API', web === 'undefined');

    // --- remove
    r = await b.ext.remove(fx.key);
    check('remove Firefox add-on deletes its folder', r.ok && !fs.existsSync(fx.path));
    r = await b.ext.remove(me.key);
    check('remove unpacked keeps the folder', r.ok && fs.existsSync(unpackedDir) && !b.ext.list().some((e) => e.key === me.key));

    // --- real network
    if (process.env.REAL) {
      const rc = await b.ext.installChrome(`https://chromewebstore.google.com/detail/dark-reader/${id}`);
      check('REAL: Chrome Web Store install (Dark Reader)', rc.ok, JSON.stringify(rc));
      const t4 = await freshTab('https://example.com/');
      check('REAL: it is loaded', Boolean((b.ext.sx.getExtension(id))));
      void t4;
      const ws = await freshTab('https://chromewebstore.google.com/detail/dark-reader/' + id);
      const hasApi = await until(() => ws.wc.executeJavaScript(`typeof chrome !== 'undefined' && typeof chrome.webstorePrivate === 'object'`), 10000);
      check('REAL: store page gets the install bridge', hasApi);
      const rf = await b.ext.installFirefox('https://addons.mozilla.org/en-US/firefox/addon/styl-us/');
      check('REAL: addons.mozilla.org install (Stylus)', rf.ok, JSON.stringify(rf).slice(0, 300));
      const up = await b.ext.checkUpdates();
      check('REAL: update check runs', up.ok, JSON.stringify(up));
    }
  } catch (err) {
    console.error(err);
    check('no exception', false, err.message);
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed}/${results.length} passed`);
  site.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  app.exit(passed === results.length ? 0 : 1);
});
