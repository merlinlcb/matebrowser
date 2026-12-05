'use strict';
// Import bookmarks and cookies from Chrome / Chromium / Brave on Linux (native or Flatpak installs).
//
// Cookies: Chromium on Linux encrypts cookie values with AES-128-CBC. "v10" values use the fixed
// password "peanuts"; "v11" values use the "<Browser> Safe Storage" password from the desktop
// keyring (libsecret, read with `secret-tool`). Key = PBKDF2-SHA1(password, "saltysalt", 1 iter,
// 16 bytes), IV = 16 spaces. Since cookie DB version 24 the plaintext starts with SHA-256(host_key).
//
// Nothing leaves the machine: values go straight from the other browser's DB into this browser's
// own session (persist:main). Nothing is logged, and the agent never sees cookies.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const HOME = os.homedir();
const CFG = process.env.XDG_CONFIG_HOME || path.join(HOME, '.config');

// [label, dir, keyring application attribute]
const BROWSERS = [
  ['Google Chrome', path.join(CFG, 'google-chrome'), 'chrome'],
  ['Google Chrome (Flatpak)', path.join(HOME, '.var/app/com.google.Chrome/config/google-chrome'), 'chrome'],
  ['Chromium', path.join(CFG, 'chromium'), 'chromium'],
  ['Chromium (Flatpak)', path.join(HOME, '.var/app/org.chromium.Chromium/config/chromium'), 'chromium'],
  ['Brave', path.join(CFG, 'BraveSoftware/Brave-Browser'), 'brave'],
  ['Brave (Flatpak)', path.join(HOME, '.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser'), 'brave'],
];

function cookieFile(dir) {
  for (const f of [path.join(dir, 'Network', 'Cookies'), path.join(dir, 'Cookies')]) {
    if (fs.existsSync(f)) return f;
  }
  return '';
}

/** Profiles that have bookmarks or cookies. extraRoots: [[label, dir, app]] (tests). */
function profiles(extraRoots = []) {
  const out = [];
  for (const [label, root, app] of [...BROWSERS, ...extraRoots]) {
    let names = {};
    try { names = JSON.parse(fs.readFileSync(path.join(root, 'Local State'), 'utf8')).profile.info_cache || {}; } catch { /* none */ }
    let dirs = [];
    try { dirs = fs.readdirSync(root).filter((d) => d === 'Default' || /^Profile \d+$/.test(d)); } catch { continue; }
    for (const d of dirs) {
      const dir = path.join(root, d);
      const bookmarks = fs.existsSync(path.join(dir, 'Bookmarks'));
      const cookies = !!cookieFile(dir);
      if (!bookmarks && !cookies) continue;
      out.push({ id: `${root}#${d}`, browser: label, profile: (names[d] && names[d].name) || d, dir, app, bookmarks, cookies });
    }
  }
  return out;
}

function readBookmarks(dir) {
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'Bookmarks'), 'utf8'));
  const out = [];
  const walk = (node) => {
    if (!node) return;
    if (node.type === 'url' && /^https?:/i.test(node.url || '')) out.push({ url: node.url, title: node.name || node.url });
    for (const c of node.children || []) walk(c);
  };
  for (const r of Object.values(data.roots || {})) if (r && typeof r === 'object') walk(r);
  return out;
}

function keyringPassword(app) {
  if (process.env.MATEBROWSER_SAFE_STORAGE_PASSWORD) return Promise.resolve(process.env.MATEBROWSER_SAFE_STORAGE_PASSWORD); // tests
  let cmd = 'secret-tool';
  let args = ['lookup', 'application', app];
  if (fs.existsSync('/.flatpak-info')) { args = ['--host', cmd, ...args]; cmd = 'flatpak-spawn'; }
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 20000 }, (err, stdout) => resolve(err ? '' : String(stdout).replace(/\n$/, '')));
  });
}

const deriveKey = (pw) => crypto.pbkdf2Sync(pw, 'saltysalt', 1, 16, 'sha1');
const IV = Buffer.alloc(16, ' ');

function decrypt(enc, keys, hostKey, dbVersion) {
  const buf = Buffer.from(enc);
  const prefix = buf.subarray(0, 3).toString('latin1');
  const key = prefix === 'v10' ? keys.v10 : prefix === 'v11' ? keys.v11 : null;
  if (!key) return null;
  try {
    const d = crypto.createDecipheriv('aes-128-cbc', key, IV);
    let plain = Buffer.concat([d.update(buf.subarray(3)), d.final()]);
    if (dbVersion >= 24 && plain.length >= 32 &&
        plain.subarray(0, 32).equals(crypto.createHash('sha256').update(hostKey).digest())) {
      plain = plain.subarray(32);
    }
    return plain.toString('utf8');
  } catch {
    return null;   // wrong key (e.g. keyring locked / different password)
  }
}

const SAMESITE = { 0: 'no_restriction', 1: 'lax', 2: 'strict' };
const CHROME_EPOCH_OFFSET = 11644473600;   // seconds between 1601-01-01 and 1970-01-01

async function readCookies(dir, app) {
  const src = cookieFile(dir);
  // Work on a copy: the other browser may be running and holding a lock.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-cookies-'));
  try {
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(src + ext)) fs.copyFileSync(src + ext, path.join(tmp, 'Cookies' + ext));
    }
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(tmp, 'Cookies'), { readOnly: true });
    let version = 0;
    try { version = Number(db.prepare("SELECT value FROM meta WHERE key='version'").get().value) || 0; } catch { /* old */ }
    const stmt = db.prepare('SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite FROM cookies');
    stmt.setReadBigInts(true);   // expires_utc (µs since 1601) is past Number.MAX_SAFE_INTEGER
    const rows = stmt.all().map((r) => ({ ...r, expires_utc: Number(r.expires_utc), is_secure: Number(r.is_secure),
      is_httponly: Number(r.is_httponly), samesite: Number(r.samesite) }));
    db.close();
    const pw = rows.some((r) => r.encrypted_value && Buffer.from(r.encrypted_value).subarray(0, 3).toString('latin1') === 'v11')
      ? await keyringPassword(app) : '';
    const keys = { v10: deriveKey('peanuts'), v11: pw ? deriveKey(pw) : null };
    const now = Date.now() / 1000;
    const out = [];
    let failed = 0;
    for (const r of rows) {
      let value = r.value;
      if (!value && r.encrypted_value && r.encrypted_value.length) {
        value = decrypt(r.encrypted_value, keys, r.host_key, version);
        if (value === null) { failed++; continue; }
      }
      const expires = Number(r.expires_utc) ? Number(r.expires_utc) / 1e6 - CHROME_EPOCH_OFFSET : 0;
      if (expires && expires < now) continue;
      out.push({ host: r.host_key, name: r.name, value, path: r.path || '/', secure: !!r.is_secure,
        httpOnly: !!r.is_httponly, sameSite: SAMESITE[r.samesite] || 'unspecified', expires });
    }
    return { cookies: out, failed, keyring: !!pw };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function setCookies(ses, list) {
  let ok = 0;
  let bad = 0;
  for (const c of list) {
    const host = c.host.replace(/^\./, '');
    const details = {
      url: `${c.secure ? 'https' : 'http'}://${host}${c.path}`, name: c.name, value: c.value, path: c.path,
      secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite,
    };
    if (c.host.startsWith('.') && !c.name.startsWith('__Host-')) details.domain = c.host;
    if (c.expires) details.expirationDate = c.expires;
    try { await ses.cookies.set(details); ok++; } catch { bad++; }
  }
  await ses.cookies.flushStore().catch(() => {});
  return { ok, bad };
}

/** Import from one profile. what: { bookmarks: bool, cookies: bool }. */
async function run({ ses, bookmarksStore, profile, what }) {
  const res = { bookmarks: 0, bookmarksSkipped: 0, cookies: 0, cookiesFailed: 0, keyring: null };
  if (what.bookmarks && profile.bookmarks) {
    const list = readBookmarks(profile.dir);
    for (const m of list.reverse()) {   // add() puts new ones on top: reverse keeps the original order
      if (bookmarksStore.find(m.url)) { res.bookmarksSkipped++; continue; }
      bookmarksStore.add(m.url, m.title);
      res.bookmarks++;
    }
  }
  if (what.cookies && profile.cookies) {
    const r = await readCookies(profile.dir, profile.app);
    const s = await setCookies(ses, r.cookies);
    res.cookies = s.ok;
    res.cookiesFailed = r.failed + s.bad;
    res.keyring = r.keyring;
  }
  return res;
}

module.exports = { profiles, readBookmarks, readCookies, run, decrypt, deriveKey, BROWSERS };
