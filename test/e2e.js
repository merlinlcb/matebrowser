'use strict';
// Phase 2 end-to-end: the real browser code (throwaway profile, but the REAL control socket and
// token, so the live SysMate can reach it) + a local test shop + real mate turns over /api/chat.
//   bin/matebrowser-e2e            (Mate Browser itself must not be running)
// Checks: "find X on site Y" works from mate while the user's tab stays put, the approval
// card for a purchase shows up with the browser's reason, and approving it completes it.
const { app } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const OUT = process.env.SMOKE_OUT || path.join(os.homedir(), '.cache', 'matebrowser-dev');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-e2e-'));
app.setPath('userData', path.join(tmp, 'matebrowser'));
const sysmate = require('../src/main/sysmate');

const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const orders = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'text/html');
  if (u.pathname === '/') {
    return res.end(page('Sock Shop', `<h1>Sock Shop</h1>
      <form role="search" action="/search"><input name="q" aria-label="Search products"><button>Search</button></form>
      <p>Welcome! Use the search box to find products.</p>`));
  }
  if (u.pathname === '/search') {
    const q = (u.searchParams.get('q') || '').toLowerCase();
    const items = [['Blue wool socks', 7.49, 1], ['Red cotton socks', 4.99, 2], ['Green hat', 12, 3]].filter(([n]) => q.split(/\s+/).some((w) => w && n.toLowerCase().includes(w)));
    return res.end(page('Search results', `<h1>Results for "${q.replace(/[<>&"]/g, '')}"</h1>` +
      (items.map(([n, p, id]) => `<div><a href="/item/${id}">${n}</a></div>`).join('') || '<p>No results</p>')));
  }
  if (u.pathname.startsWith('/item/')) {
    const id = u.pathname.split('/')[2];
    const [n, p] = { 1: ['Blue wool socks', '7.49'], 2: ['Red cotton socks', '4.99'], 3: ['Green hat', '12.00'] }[id] || ['?', '0'];
    return res.end(page(n, `<h1>${n}</h1><p class="price">Price: $${p}</p><p>In stock.</p>
      <form action="/checkout/${id}" method="post"><button>Place order</button></form>`));
  }
  if (u.pathname.startsWith('/checkout/')) { orders.push(u.pathname); return res.end(page('Order placed', '<h1>Order placed. Thank you!</h1>')); }
  res.statusCode = 404; res.end('nope');
});

const b = require('../src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') { results.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail ? String(detail).slice(0, 900) : ''}`); }

/** One mate turn; approve or reject approval cards with `onApproval(ev) -> bool`. */
async function turn(message, onApproval = () => false) {
  const frames = [];
  await sysmate.chat(message, (f) => {
    frames.push(f);
    if (f.type === 'tool_call') console.log(`  tool ${f.name} ${JSON.stringify(f.args).slice(0, 220)}`);
    if (f.type === 'tool_result') console.log(`  -> ${f.ok ? 'ok' : 'FAIL'} ${String(f.output).split('\n').slice(0, 2).join(' | ').slice(0, 200)}`);
    if (f.type === 'assistant') console.log(`  mate: ${f.text.slice(0, 400)}`);
    if (f.type === 'error') console.log(`  error: ${f.text}`);
    if (f.type === 'lane') console.log(`  lane: ${f.model} · ${f.why}`);
    if (f.type === 'approval_request') {
      console.log(`  APPROVAL: ${f.description}\n${f.command.split('\n')[0]}`);
      const ok = onApproval(f);
      sysmate.approve(f.id, ok, ok ? '' : 'test: rejected').catch(() => {});
    }
  });
  return frames;
}

app.whenReady().then(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const SITE = `http://127.0.0.1:${server.address().port}`;
  try {
    while (!(b.win && b.tabs && b.tabs.active && b.control)) await sleep(200);
    await sleep(1500);
    const st = await sysmate.state();
    if (!st.ok) throw new Error('SysMate is not reachable: ' + st.error);
    await sysmate.reset();
    const userTab = b.tabs.active;
    const userUrl = userTab.wc.getURL();

    // 1. find X on site Y, while the user keeps browsing
    const t0 = Date.now();
    let frames = await turn(`Using the browser, find the price of the blue socks on ${SITE}/ and tell me just the price.`);
    const answer = frames.filter((f) => f.type === 'assistant').map((f) => f.text).join('\n');
    const used = frames.filter((f) => f.type === 'tool_call').map((f) => f.name);
    check('mate used the browser tools', used.includes('browser_open') || used.includes('browser_act'), used.join(','));
    check('mate found the price ($7.49)', /7\.49/.test(answer), answer);
    check('no approval card for read-only browsing', !frames.some((f) => f.type === 'approval_request'));
    check('user tab untouched', b.tabs.active === userTab && userTab.wc.getURL() === userUrl && b.tabs.list.length === 1);
    console.log(`  (took ${Math.round((Date.now() - t0) / 1000)}s)`);
    fs.writeFileSync(path.join(OUT, 'p2-03-e2e-chrome.png'), (await b.win.webContents.capturePage()).toPNG());

    // 2. purchase: the card must appear with the browser's reason; reject first, then approve
    let card = null;
    frames = await turn('Now place the order for those blue socks.', (ev) => { card = ev; return false; });
    check('approval card for "Place order"', card && /Place order/.test(card.description + card.command), card ? card.description : 'no card');
    check('rejected -> no order', orders.length === 0, orders.join(','));
    card = null;
    frames = await turn('I changed my mind, go ahead and place the order for the blue socks.', (ev) => { card = ev; return true; });
    check('approved -> order placed', orders.length === 1 && /checkout\/1/.test(orders[0]), `card=${Boolean(card)} orders=${orders.join(',')}`);
    const final = frames.filter((f) => f.type === 'assistant').map((f) => f.text).join('\n');
    check('mate reports the order', /placed|order/i.test(final), final);
  } catch (err) {
    check('no exceptions', false, err.stack);
  }
  const failed = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  b.spaces.closeAll();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
});
