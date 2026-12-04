'use strict';
// Smoke test: run the real browser with a throwaway profile, drive it, capture its views.
//   bin/matebrowser-smoke [outdir]      (CHAT=1 also runs a SysMate chat + approval-reject)
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const OUT = process.env.SMOKE_OUT || path.join(os.homedir(), '.cache', 'matebrowser-dev');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-smoke-'));
process.env.XDG_CONFIG_HOME = tmp;
process.env.MATEBROWSER_SOCK = path.join(tmp, 'mb.sock'); // never touch a real browser's socket
app.setPath('userData', path.join(tmp, 'matebrowser'));
fs.mkdirSync(OUT, { recursive: true });

const b = require('../src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); }
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(step); }
  return null;
}
const chromeJs = (code) => b.win.webContents.executeJavaScript(code);
async function shot(name) {
  const c = await b.win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, name + '-chrome.png'), c.toPNG());
  const t = b.tabs.active;
  if (t) fs.writeFileSync(path.join(OUT, name + '-tab.png'), (await t.wc.capturePage()).toPNG());
}
async function loaded(t) { return until(() => !t.wc.isLoading() && t.wc.getURL()); }

app.whenReady().then(async () => {
  try {
    await until(() => b.win && b.tabs && b.tabs.active);
    await sleep(2500);
    check('starts with one tab on newtab', b.tabs.list.length === 1 && b.tabs.active.wc.getURL().startsWith('mate://newtab'), b.tabs.active.wc.getURL());
    await shot('01-newtab');

    // address bar typing → navigation
    await chromeJs(`(() => { const a = document.getElementById('address'); a.focus(); a.value = 'example.com'; a.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true})); })()`);
    const t = b.tabs.active;
    await until(() => t.wc.getURL().startsWith('https://example.com'));
    await loaded(t);
    check('address bar navigates', t.wc.getURL().startsWith('https://example.com'), t.wc.getURL());
    check('history recorded', b.stores.history.list('example').length === 1);
    const addr = await until(() => chromeJs(`document.getElementById('address').value`).then((v) => v.startsWith('https://example.com') && v));
    check('address bar shows URL', addr, addr || '');

    // search fallback
    const { resolveInput } = require('../src/main/tabs');
    check('search fallback', resolveInput('hello world').startsWith('https://duckduckgo.com/?q=hello%20world'));
    check('local host uses http', resolveInput('localhost:8760') === 'http://localhost:8760');

    // omnibox suggestions + autofill
    const sug = await chromeJs(`mb.invoke('omnibox:suggest', 'exa')`);
    check('omnibox autofill', sug.autofill === 'example.com', JSON.stringify(sug.autofill));
    check('omnibox history item', sug.items.some((i) => i.type === 'history'));

    // find in page
    await chromeJs(`document.getElementById('find-input')`);
    b.send('ui:find');
    await sleep(300);
    await chromeJs(`(() => { const f = document.getElementById('find-input'); f.value = 'domain'; f.dispatchEvent(new Event('input')); })()`);
    const count = await until(() => chromeJs(`document.getElementById('find-count').textContent`).then((v) => /of/.test(v) && v));
    check('find in page', count, count || '');
    await shot('02-example-find');
    await chromeJs(`document.getElementById('find-close').click()`);

    // zoom + bookmark
    b.tabs.zoom(1); await sleep(200);
    check('zoom in', b.tabs.snapshot().active.zoom > 100, String(b.tabs.snapshot().active.zoom));
    b.tabs.zoom(0);
    b.toggleBookmark(); await sleep(100);
    check('bookmark', b.tabs.snapshot().active.bookmarked);

    // tabs: new, cycle, close, reopen
    b.newTab(); await sleep(500);
    check('new tab', b.tabs.list.length === 2);
    b.tabs.cycle(1); await sleep(100);
    check('cycle tabs', b.tabs.active === b.tabs.list[0]);
    b.tabs.close(b.tabs.list[1].id); await sleep(100);
    b.tabs.close(b.tabs.list[0].id); await sleep(300);
    check('closing last tab leaves a new tab', b.tabs.list.length === 1);
    b.tabs.reopenClosed(); await sleep(1500);
    check('reopen closed tab', b.tabs.list.some((x) => x.wc.getURL().startsWith('https://example.com')));

    // internal pages
    for (const page of ['history', 'bookmarks', 'downloads', 'settings']) {
      b.openInternal(page);
      const at = b.tabs.active;
      await loaded(at);
      await sleep(600);
      const ok = await at.wc.executeJavaScript(`!!window.matePages && document.querySelectorAll('.item, .field, select, .empty').length`);
      check(`mate://${page} renders`, ok, String(ok));
      if (page === 'history' || page === 'settings') await shot('03-' + page);
    }
    // web pages must not get the pages API
    b.tabs.navigate('https://example.com'); await loaded(b.tabs.active); await sleep(300);
    check('web page has no matePages API', await b.tabs.active.wc.executeJavaScript(`typeof window.matePages === 'undefined' && typeof window.mb === 'undefined'`));

    // download into the throwaway profile
    require('../src/main/config').update({ downloads: { dir: tmp } });
    b.tabs.active.wc.downloadURL('https://www.rfc-editor.org/rfc/rfc2606.txt');
    const dl = await until(() => b.stores.downloads.list().find((d) => d.state === 'completed'), 30000);
    check('download completes', dl && fs.existsSync(dl.path), dl ? dl.filename : 'none');

    // error page
    b.tabs.navigate('https://does-not-exist.invalid'); await sleep(2500);
    check('error page for bad host', b.tabs.active.wc.getURL().startsWith('mate://error/') && b.tabs.snapshot().active.url === 'https://does-not-exist.invalid/', b.tabs.snapshot().active.url);

    // adblock
    const blocked = await until(() => require('../src/main/adblock').isEnabled(), 20000);
    check('adblock active', blocked);

    // sidebar ↔ SysMate
    const st = await chromeJs(`mb.invoke('mate:state')`);
    check('SysMate state reachable', st.ok, st.ok ? `model=${st.data.model} turns=${st.data.turns}` : st.error);
    const dot = await until(() => chromeJs(`document.getElementById('mate-dot').className`).then((c) => c === 'dot' && c));
    check('sidebar shows connected', dot);
    b.tabs.navigate('https://example.com'); await loaded(b.tabs.active);
    await chromeJs(`document.getElementById('share').click()`);
    const ctx = await until(() => chromeJs(`document.getElementById('ctx').textContent`));
    check('share this page chip', /Example Domain/.test(ctx || ''), ctx || '');
    await shot('04-sidebar');

    // not-running state: point at a dead port
    const cfg = require('../src/main/config');
    const realUrl = cfg.get().sysmate.url;
    cfg.update({ sysmate: { url: 'http://127.0.0.1:9' } });
    b.send('mate:reconnect');
    const down = await until(() => chromeJs(`!document.getElementById('down').classList.contains('hidden') && document.getElementById('send').disabled`));
    check('not-running state shown', down);
    await shot('04b-down');
    const started = await chromeJs(`mb.invoke('mate:start-service')`);
    check('start service (already running = no-op)', started.ok, started.error || '');
    cfg.update({ sysmate: { url: realUrl } });
    b.send('mate:reconnect');
    check('reconnects', await until(() => chromeJs(`document.getElementById('down').classList.contains('hidden')`)));

    if (process.env.CHAT === '1' && st.ok) {
      await chromeJs(`(() => { const i = document.getElementById('input'); i.value = 'In one short sentence: what is the title of this page? Do not use any tools.'; document.getElementById('send').click(); })()`);
      const ans = await until(() => chromeJs(`document.getElementById('send').disabled ? '' : (document.querySelectorAll('#log .msg.assistant').length > 1 || document.querySelector('#log .msg.error') ? [...document.querySelectorAll('#log .msg.assistant, #log .msg.error')].pop().innerText : '')`), 300000, 1000);
      check('chat turn with page context', ans && /Example Domain/i.test(ans), (ans || '').replace(/\s+/g, ' ').slice(-200));
      await shot('05-chat');
      await chromeJs(`(() => { const i = document.getElementById('input'); i.value = 'Restart my user unit mate-reminders.timer.'; document.getElementById('send').click(); })()`);
      const card = await until(() => chromeJs(`!!document.querySelector('.approval [data-no]')`), 300000, 1000);
      check('approval card appears', card);
      if (card) {
        await shot('06-approval');
        await chromeJs(`document.querySelector('.approval [data-no]').click()`);
        const v = await until(() => chromeJs(`(document.querySelector('.approval .verdict') || {}).textContent`), 10000);
        check('approval reject sent', v === 'rejected', v || '');
      }
      await until(() => chromeJs(`!document.getElementById('send').disabled`), 300000, 1000);
      await shot('07-after');
    }
  } catch (err) {
    check('no exceptions', false, err.stack);
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
});
