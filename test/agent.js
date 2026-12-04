'use strict';
// Phase 2 test: agent Spaces driven over the control socket by SysMate's browsertool.py,
// against a local test shop. Throwaway profile and socket; real browser code.
//   bin/matebrowser-agent-test [outdir]
const { app, BrowserWindow } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const OUT = process.env.SMOKE_OUT || path.join(os.homedir(), '.cache', 'matebrowser-dev');
const TOOL = process.env.BROWSERTOOL || path.join(os.homedir(), 'sysmate', 'browsertool.py');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-agent-'));
process.env.XDG_CONFIG_HOME = tmp;
process.env.MATEBROWSER_SOCK = path.join(tmp, 'mb.sock');
app.setPath('userData', path.join(tmp, 'matebrowser'));
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- test site
const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'text/html');
  if (u.pathname === '/') {
    return res.end(page('Test Shop', `<h1>Test Shop</h1>
      <form role="search" action="/search"><input name="q" aria-label="Search products"><button>Search</button></form>
      <a href="/item/1">Blue socks</a> <a href="/item/2">Red socks</a>
      <button id="plain" onclick="this.textContent='Clicked!'">Plain button</button>
      <select aria-label="Size"><option value="s">Small</option><option value="m">Medium</option></select>
      <label>Password <input type="password" aria-label="Password"></label>
      <a href="/popup" target="_blank">Open in new window</a>
      <button onclick="alert('hello from the page')">Alert me</button>
      <div style="height:2000px"></div><p>Bottom of the page</p>`));
  }
  if (u.pathname === '/search') {
    const q = (u.searchParams.get('q') || '').replace(/[<>&]/g, '');
    return res.end(page(`Results for ${q}`, `<h1>Results for ${q}</h1><a href="/item/1">Blue socks — $5</a>
      <div id="later"></div><script>setTimeout(() => { document.getElementById('later').textContent = 'Loaded later'; }, 800)</script>`));
  }
  if (u.pathname.startsWith('/item/')) {
    return res.end(page('Blue socks', `<h1>Blue socks</h1><p>Price: $5</p>
      <button onclick="this.textContent='In cart (1)'">Add to cart</button>
      <form action="/checkout" method="post"><button>Place order</button></form>
      <textarea aria-label="Message to seller"></textarea>`));
  }
  if (u.pathname === '/checkout') return res.end(page('Order placed', '<h1>Order placed</h1>'));
  if (u.pathname === '/popup') return res.end(page('Popup page', '<h1>Popup page</h1>'));
  res.statusCode = 404; res.end('nope');
});

// ---------------------------------------------------------------- harness
const b = require('../src/main/main.js');
const config = require('../src/main/config');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') { results.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${ok ? '' : String(detail).slice(0, 600)}`); }
async function until(fn, ms = 15000, step = 200) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(step); }
  return null;
}
function tool(...args) {
  return new Promise((resolve) => {
    execFile('/usr/bin/python3', [TOOL, ...args], { env: process.env, timeout: 120000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, out: String(stdout) + String(stderr) });
    });
  });
}
const refOf = (out, re) => { const m = out.match(re); return m ? Number(m[1]) : null; };
const act = (steps, ...extra) => tool('act', '--steps', JSON.stringify(steps), ...extra);
async function classify(method, params) {
  const r = await tool('classify', method, '--json', JSON.stringify(params));
  try { return JSON.parse(r.out); } catch { return { error: r.out }; }
}

app.whenReady().then(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const P = server.address().port;
  const SITE = `http://127.0.0.1:${P}`;
  try {
    await until(() => b.win && b.tabs && b.tabs.active && b.control);
    await sleep(1500);
    config.update({ agent: { denyDomains: ['localhost'] } });
    const userTab = b.tabs.active;
    const userTabs = b.tabs.list.length;

    // socket + token
    const sockMode = fs.statSync(process.env.MATEBROWSER_SOCK).mode & 0o777;
    const tokMode = fs.statSync(path.join(tmp, 'matebrowser', 'token')).mode & 0o777;
    check('socket and token are mode 600', sockMode === 0o600 && tokMode === 0o600, `${sockMode.toString(8)} ${tokMode.toString(8)}`);
    const bad = await new Promise((resolve) => {
      const c = require('node:net').connect(process.env.MATEBROWSER_SOCK, () => c.write(JSON.stringify({ token: 'x', method: 'spaces' }) + '\n'));
      let d = ''; c.on('data', (x) => { d += x; }); c.on('close', () => resolve(d));
    });
    check('bad token refused', /bad token/.test(bad), bad);
    let r = await tool('spaces');
    check('spaces list (empty)', r.code === 0 && /none/.test(r.out), r.out);

    // open: new Space, snapshot with refs, user's tab untouched
    r = await tool('open', SITE + '/', '--task', 'find socks');
    check('open in a Space', r.code === 0 && /Test Shop/.test(r.out) && /\[\d+\] textbox "Search products"/.test(r.out), r.out);
    console.log(r.out.split('\n').slice(0, 30).join('\n'));
    check('user tabs untouched', b.tabs.list.length === userTabs && b.tabs.active === userTab && !b.tabs.list.some((t) => t.wc.getURL().includes(String(P))));
    check('no visible extra window', BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length === 1);
    const badge = await until(() => b.win.webContents.executeJavaScript(`document.querySelectorAll('#spaces .space-chip').length`));
    check('Space badge in the tab strip', badge === 1, String(badge));

    // low-risk batch: type in the search form + Enter, wait for lazy text
    const q = refOf(r.out, /\[(\d+)\] textbox "Search products"/);
    r = await act([{ do: 'type', ref: q, text: 'socks', enter: true }, { do: 'wait_text', text: 'Loaded later' }]);
    check('search form + Enter runs without approval', r.code === 0 && /Results for socks/.test(r.out) && /Loaded later/.test(r.out), r.out);

    // peek: frames reach the sidebar
    const sp = b.spaces.latest();
    b.spaces.peek(sp.id);
    const framed = await until(() => b.win.webContents.executeJavaScript(`(document.getElementById('peek-img').src || '').startsWith('data:image/jpeg') && !document.getElementById('peek').classList.contains('hidden')`), 8000);
    check('peek panel shows live frames', framed);
    await sleep(500);
    fs.writeFileSync(path.join(OUT, 'p2-01-peek-chrome.png'), (await b.win.webContents.capturePage()).toPNG());

    // item page: click a link, then the risky button
    r = await tool('snapshot', '--find', 'socks');
    const link = refOf(r.out, /\[(\d+)\] link "Blue socks/);
    check('snapshot find', r.code === 0 && link, r.out);
    r = await act([{ do: 'click', ref: link }]);
    check('click a link', r.code === 0 && /Place order/.test(r.out), r.out);
    const cart = refOf(r.out, /\[(\d+)\] button "Add to cart"/);
    const order = refOf(r.out, /\[(\d+)\] button "Place order"/);
    const msg = refOf(r.out, /\[(\d+)\] textbox "Message to seller"/);
    r = await act([{ do: 'click', ref: cart }]);
    check('"Add to cart" needs no approval', r.code === 0 && /In cart/.test(r.out), r.out);
    r = await act([{ do: 'click', ref: order }]);
    check('"Place order" refused without approval', r.code === 3 && /needs the user's approval/.test(r.out) && !/Order placed/.test(r.out), r.out);
    let c = await classify('act', { steps: [{ do: 'click', ref: order }] });
    check('classify flags "Place order"', c.token && c.needs.length === 1 && /Place order/.test(c.needs[0].reason), JSON.stringify(c));
    r = await act([{ do: 'click', ref: cart }], '--approval', c.token);
    check('token bound to its exact call', r.code !== 0 && /different action/.test(r.out), r.out);
    c = await classify('act', { steps: [{ do: 'click', ref: order }] });
    r = await act([{ do: 'click', ref: order }], '--approval', c.token);
    check('approved "Place order" runs', r.code === 0 && /Order placed/.test(r.out), r.out);
    r = await act([{ do: 'back' }]);
    r = await act([{ do: 'click', ref: order }], '--approval', c.token);
    check('token is single-use', r.code !== 0, r.out);

    // message box + Enter, eval
    r = await tool('snapshot');
    const msg2 = refOf(r.out, /\[(\d+)\] textbox "Message to seller"/) || msg;
    c = await classify('act', { steps: [{ do: 'type', ref: msg2, text: 'hi', enter: true }] });
    check('Enter in a message box needs approval', c.token && /message box/.test(c.needs[0]?.reason || ''), JSON.stringify(c));
    r = await act([{ do: 'type', ref: msg2, text: 'typing alone is fine' }]);
    check('typing without Enter is low-risk', r.code === 0, r.out);
    r = await act([{ do: 'eval', js: 'document.title' }]);
    check('eval needs approval', r.code === 3, r.out);

    // home page: password, select, alert, new-window link, scroll, screenshot
    r = await act([{ do: 'navigate', url: SITE + '/' }]);
    const pw = refOf(r.out, /\[(\d+)\] textbox "Password"/);
    const size = refOf(r.out, /\[(\d+)\] combobox "Size"/);
    const alertBtn = refOf(r.out, /\[(\d+)\] button "Alert me"/);
    const plain = refOf(r.out, /\[(\d+)\] button "Plain button"/);
    r = await act([{ do: 'type', ref: pw, text: 'hunter2' }]);
    check('password field refused outright', r.code === 4 && /password/.test(r.out), r.out);
    c = await classify('act', { steps: [{ do: 'type', ref: pw, text: 'x' }] });
    check('classify refuses password typing', c.refuse && !c.token, JSON.stringify(c));
    r = await act([{ do: 'select', ref: size, value: 'Medium' }, { do: 'click', ref: plain }, { do: 'click', ref: alertBtn },
      { do: 'scroll', direction: 'down' }, { do: 'screenshot' }], '--no-snapshot');
    const shot = (r.out.match(/screenshot saved to (\S+)/) || [])[1];
    check('select + click + alert + scroll + screenshot batch', r.code === 0 && /selected "Medium"/.test(r.out) && /Page dialogs: alert/.test(r.out) && shot && fs.existsSync(shot), r.out);
    if (shot) fs.copyFileSync(shot, path.join(OUT, 'p2-02-space-screenshot.png'));
    r = await tool('snapshot', '--find', 'Clicked');
    check('click changed the page', /Clicked!/.test(r.out), r.out);
    r = await tool('snapshot', '--find', 'Open in new window');
    const popup = refOf(r.out, /\[(\d+)\] link "Open in new window"/);
    r = await act([{ do: 'click', ref: popup }, { do: 'wait_text', text: 'Popup page' }]);
    check('target=_blank stays in the Space', r.code === 0 && /\/popup/.test(r.out) && BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length === 1, r.out);
    r = await act([{ do: 'click', ref: 99999 }]);
    check('unknown ref is a clear error', r.code === 1 && /not known/.test(r.out), r.out);

    // deny list: localhost is denied in this test
    r = await tool('open', `http://localhost:${P}/`, '--space', String(sp.id));
    check('deny-listed site needs approval to open', r.code === 3 && /deny list/.test(r.out), r.out);
    c = await classify('open', { url: `http://localhost:${P}/`, space: String(sp.id) });
    r = await tool('open', `http://localhost:${P}/`, '--space', String(sp.id), '--approval', c.token || '');
    check('approved open of deny-listed site shows the page', r.code === 0 && /Test Shop/.test(r.out), r.out);
    r = await tool('snapshot');
    check('reading a deny-listed page needs approval', r.code === 3, r.out);

    // second Space, list, show as tab, close
    r = await tool('open', SITE + '/search?q=hats', '--task', 'hats');
    r = await tool('spaces');
    check('two Spaces listed', r.code === 0 && (r.out.match(/^Space \d/gm) || []).length === 2, r.out);
    r = await tool('show', '--space', String(sp.id));
    check('show opens a background tab', r.code === 0 && b.tabs.list.length === userTabs + 1 && b.tabs.active === userTab, r.out);
    r = await tool('close', '--space', 'all');
    check('close all', r.code === 0 && b.spaces.list().length === 0, r.out);
    r = await tool('snapshot');
    check('no Space -> clear message', r.code === 1 && /no Space is open/.test(r.out), r.out);

    // settings page edits the deny list (and filters junk)
    b.openInternal('settings');
    const st = b.tabs.active;
    await until(() => !st.wc.isLoading() && st.wc.getURL().startsWith('mate://settings'));
    await until(() => st.wc.executeJavaScript(`document.getElementById('deny').value.includes('localhost')`));
    await st.wc.executeJavaScript(`(() => { const t = document.getElementById('deny'); t.value = 'localhost\\nexample.org\\nbad host!'; t.dispatchEvent(new Event('change')); document.getElementById('agent').scrollIntoView(); })()`);
    const saved2 = await until(() => { const d = config.get().agent.denyDomains; return d.length === 2 && d.includes('example.org') && d; });
    check('settings: deny list saved (invalid entry dropped)', saved2, JSON.stringify(config.get().agent.denyDomains));
    await sleep(300);
    fs.writeFileSync(path.join(OUT, 'p2-04-settings-agent.png'), (await st.wc.capturePage()).toPNG());

    // not running
    const saved = process.env.MATEBROWSER_SOCK;
    process.env.MATEBROWSER_SOCK = path.join(tmp, 'nope.sock');
    r = await tool('spaces');
    check('browser not running -> exit 2', r.code === 2 && /not running/.test(r.out), r.out);
    process.env.MATEBROWSER_SOCK = saved;
  } catch (err) {
    check('no exceptions', false, err.stack);
  }
  const failed = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
});
