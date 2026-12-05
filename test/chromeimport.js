'use strict';
// Phase 5: Chrome/Chromium/Brave import. Builds a synthetic Chromium profile (Bookmarks JSON +
// a Cookies DB with v10, v11 and DB-version-24 host-hash values, an expired cookie and one
// encrypted with a wrong key), imports it through the real mate://settings page into a throwaway
// profile, and checks what landed in the session.  bin/matebrowser-import-test
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const OUT = process.env.SMOKE_OUT || path.join(os.homedir(), '.cache', 'matebrowser-dev');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-import-'));
process.env.XDG_CONFIG_HOME = tmp;
process.env.MATEBROWSER_SOCK = path.join(tmp, 'mb.sock');
process.env.MATEBROWSER_NO_WELCOME = '1';
process.env.MATEBROWSER_SAFE_STORAGE_PASSWORD = 'test-keyring-pw';
app.setPath('userData', path.join(tmp, 'matebrowser'));
fs.mkdirSync(OUT, { recursive: true });

// ---- synthetic profile
const root = path.join(tmp, 'fakechromium');
const prof = path.join(root, 'Default');
fs.mkdirSync(path.join(prof, 'Network'), { recursive: true });
fs.writeFileSync(path.join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Test Person' } } } }));
fs.writeFileSync(path.join(prof, 'Bookmarks'), JSON.stringify({ roots: {
  bookmark_bar: { type: 'folder', children: [
    { type: 'url', name: 'Example', url: 'https://example.com/' },
    { type: 'folder', name: 'Dev', children: [{ type: 'url', name: 'Electron', url: 'https://www.electronjs.org/' }] },
    { type: 'url', name: 'JS link', url: 'javascript:alert(1)' },
  ] },
  other: { type: 'folder', children: [{ type: 'url', name: 'Wikipedia', url: 'https://en.wikipedia.org/' }] },
} }));

const key = (pw) => crypto.pbkdf2Sync(pw, 'saltysalt', 1, 16, 'sha1');
function enc(prefix, pw, host, value, hostHash) {
  const c = crypto.createCipheriv('aes-128-cbc', key(pw), Buffer.alloc(16, ' '));
  const plain = hostHash ? Buffer.concat([crypto.createHash('sha256').update(host).digest(), Buffer.from(value)]) : Buffer.from(value);
  return Buffer.concat([Buffer.from(prefix), c.update(plain), c.final()]);
}
const chromeTime = (unix) => BigInt(Math.round((unix + 11644473600) * 1e6));
const future = Date.now() / 1000 + 86400 * 30;
{
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(prof, 'Network', 'Cookies'));
  db.exec(`CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO meta VALUES('version','24');
    CREATE TABLE cookies(host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT,
      expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER);`);
  const ins = db.prepare('INSERT INTO cookies VALUES (?,?,?,?,?,?,?,?,?)');
  ins.run('.example.com', 'v11c', '', enc('v11', 'test-keyring-pw', '.example.com', 'secret-v11', true), '/', chromeTime(future), 1, 1, 1);
  ins.run('example.org', 'v10c', '', enc('v10', 'peanuts', 'example.org', 'plain-v10', true), '/', chromeTime(future), 0, 0, -1);
  ins.run('example.net', 'plainc', 'clear-value', Buffer.alloc(0), '/app', 0, 1, 0, 2);
  ins.run('.example.com', 'expired', '', enc('v11', 'test-keyring-pw', '.example.com', 'old', true), '/', chromeTime(Date.now() / 1000 - 3600), 1, 0, 0);
  ins.run('.example.com', 'wrongkey', '', enc('v11', 'some-other-pw', '.example.com', 'nope', true), '/', chromeTime(future), 1, 0, 0);
  db.close();
}
process.env.MATEBROWSER_IMPORT_ROOTS = JSON.stringify([['Test Chromium', root, 'chromium']]);

const b = require('../src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); }
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(step); }
  return null;
}

app.whenReady().then(async () => {
  try {
    const ci = require('../src/main/chromeimport');
    const list = ci.profiles([['Test Chromium', root, 'chromium']]);
    const p = list.find((x) => x.browser === 'Test Chromium');
    check('profile found with its name', p && p.profile === 'Test Person' && p.bookmarks && p.cookies, JSON.stringify(p && p.profile));
    const r = await ci.readCookies(p.dir, 'chromium');
    const by = Object.fromEntries(r.cookies.map((c) => [c.name, c]));
    check('v11 + host-hash decrypted', by.v11c && by.v11c.value === 'secret-v11', by.v11c && by.v11c.value);
    check('v10 decrypted', by.v10c && by.v10c.value === 'plain-v10');
    check('unencrypted value kept', by.plainc && by.plainc.value === 'clear-value' && by.plainc.path === '/app');
    check('expired skipped', !by.expired);
    check('wrong key counted, not imported', !by.wrongkey && r.failed === 1, `failed=${r.failed}`);
    check('bookmarks: http(s) only, nested', ci.readBookmarks(p.dir).map((m) => m.url).join(' ') ===
      'https://example.com/ https://www.electronjs.org/ https://en.wikipedia.org/');

    // through the real settings page
    await until(() => b.win && b.tabs && b.tabs.active);
    await sleep(1500);
    b.tabs.create('mate://settings/#import');
    const t = b.tabs.active;
    const js = (code) => t.wc.executeJavaScript(code);
    const opt = await until(() => js(`[...document.querySelectorAll('#imp-profile option')].map(o => o.textContent).join('|')`).then((v) => v.includes('Test Chromium') && v));
    check('settings lists the profile', opt, opt || '');
    await js(`(() => { const s = document.getElementById('imp-profile'); s.value = [...s.options].find(o => o.textContent.includes('Test Chromium')).value;
      document.getElementById('imp-cookies').checked = true; document.getElementById('imp-run').click(); })()`);
    const msg = await until(() => js(`document.getElementById('imp-msg').textContent`).then((v) => v && v !== 'Importing…' && v));
    check('import message', msg && /3 bookmark\(s\)/.test(msg) && /3 cookie\(s\)/.test(msg) && /1 couldn't be decrypted/.test(msg), msg || '');
    const ck = await b.ses.cookies.get({});
    const names = ck.map((c) => c.name).sort().join(',');
    check('cookies in the browser session', names === 'plainc,v10c,v11c', names);
    const v11 = ck.find((c) => c.name === 'v11c');
    check('cookie attributes kept', v11 && v11.domain === '.example.com' && v11.secure && v11.httpOnly && v11.sameSite === 'lax' && v11.expirationDate > Date.now() / 1000,
      JSON.stringify(v11 && { d: v11.domain, s: v11.sameSite }));
    check('bookmarks in the store', b.stores.bookmarks.list().length === 3 && b.stores.bookmarks.list()[0].url === 'https://example.com/');
    await js(`document.getElementById('imp-run').click()`);
    const msg2 = await until(() => js(`document.getElementById('imp-msg').textContent`).then((v) => v !== msg && v.startsWith('Imported') && v));
    check('second import skips duplicate bookmarks', msg2 && /0 bookmark\(s\) \(3 already here\)/.test(msg2), msg2 || '');
    fs.writeFileSync(path.join(OUT, 'import-settings.png'), (await t.wc.capturePage()).toPNG());
    // a web page can't call it
    b.tabs.create('https://example.com/');
    await sleep(2500);
    const blocked = await b.tabs.active.wc.executeJavaScript('typeof window.matePages');
    check('web pages have no import API', blocked === 'undefined');
  } catch (err) {
    check('no exception', false, err.stack);
  }
  const ok = results.every(Boolean);
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(ok ? 0 : 1);
});
