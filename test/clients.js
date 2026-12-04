'use strict';
// Phase 2: the other front ends against a live Mate Browser (real socket + token, throwaway
// profile): the mate-browser CLI (what Goose / Claude Code use), mate's MCP server (Open WebUI /
// Discord), and the `mate` terminal client (one-shot, approvals answered "n" on stdin).
//   bin/matebrowser-clients        (Mate Browser itself must not be running)
const { app } = require('electron');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-clients-'));
app.setPath('userData', path.join(tmp, 'matebrowser'));
const HOME = os.homedir();
const MATE_BROWSER = path.join(HOME, 'sysmate', 'mate-browser');
const MATE = path.join(HOME, 'sysmate', 'mate');

const page = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const orders = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'text/html');
  if (u.pathname === '/') return res.end(page('Sock Shop', `<h1>Sock Shop</h1><form role="search" action="/search"><input name="q" aria-label="Search products"><button>Search</button></form>`));
  if (u.pathname === '/search') return res.end(page('Search results', `<h1>Results</h1><div><a href="/item/1">Blue wool socks</a> $7.49</div><div><a href="/item/2">Red cotton socks</a> $4.99</div>`));
  if (u.pathname === '/item/1') return res.end(page('Blue wool socks', `<h1>Blue wool socks</h1><p>Price: $7.49</p><form action="/checkout" method="post"><button>Place order</button></form>`));
  if (u.pathname === '/checkout') { orders.push(1); return res.end(page('Order placed', '<h1>Order placed</h1>')); }
  res.statusCode = 404; res.end('nope');
});

const b = require('../src/main/main.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') { results.push({ name, ok: Boolean(ok) }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${ok ? '' : String(detail).slice(0, 900)}`); }
const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 600000, maxBuffer: 1 << 24, ...opts }, (err, stdout, stderr) =>
    resolve({ code: err ? (err.code ?? 1) : 0, out: String(stdout) + String(stderr) }));
});
const refOf = (out, re) => { const m = out.match(re); return m ? Number(m[1]) : null; };

async function mcp(name, args) {
  const token = fs.readFileSync(path.join(HOME, '.config', 'sysmate', 'mcp-token'), 'utf8').trim();
  const r = await fetch('http://127.0.0.1:8761/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const j = await r.json();
  const res = j.result || {};
  return { isError: Boolean(res.isError), text: (res.content || []).map((c) => c.text).join('\n'), raw: j };
}

app.whenReady().then(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const SITE = `http://127.0.0.1:${server.address().port}`;
  try {
    while (!(b.win && b.tabs && b.tabs.active && b.control && b.control.server)) await sleep(200);
    await sleep(1000);
    const userTab = b.tabs.active;

    // --- mate-browser CLI (Goose / Claude Code path)
    let r = await run(MATE_BROWSER, ['open', SITE + '/', '--task', 'cli test']);
    check('mate-browser open', r.code === 0 && /Sock Shop/.test(r.out), r.out);
    const q = refOf(r.out, /\[(\d+)\] textbox "Search products"/);
    r = await run(MATE_BROWSER, ['act', '--steps', JSON.stringify([{ do: 'type', ref: q, text: 'socks', enter: true }, { do: 'wait_text', text: 'Results' }])]);
    check('mate-browser act (search)', r.code === 0 && /\$7\.49/.test(r.out), r.out);
    const item = refOf(r.out, /\[(\d+)\] link "Blue wool socks"/);
    r = await run(MATE_BROWSER, ['act', '--steps', JSON.stringify([{ do: 'click', ref: item }])]);
    const order = refOf(r.out, /\[(\d+)\] button "Place order"/);
    r = await run(MATE_BROWSER, ['act', '--steps', JSON.stringify([{ do: 'click', ref: order }])]);
    check('mate-browser: "Place order" refused (exit 3)', r.code === 3 && orders.length === 0, `${r.code} ${r.out}`);

    // --- MCP (Open WebUI / Discord path)
    let m = await mcp('browser_snapshot', { find: 'Place order' });
    check('MCP browser_snapshot', !m.isError && /Place order/.test(m.text), JSON.stringify(m.raw).slice(0, 600));
    m = await mcp('browser_act', { steps: [{ do: 'click', ref: order }] });
    check('MCP: risky click refused, nothing ordered', m.isError && /approval/.test(m.text) && orders.length === 0, m.text);
    m = await mcp('browser_spaces', { action: 'close', space: 'all' });
    check('MCP browser_spaces close', !m.isError, m.text);

    // --- mate terminal client: one-shot, approvals answered "n"
    const child = spawn(MATE, ['-n', `Using the browser, find the price of the blue wool socks on ${SITE}/ and reply with only the price.`], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (/run it\?/.test(String(d))) child.stdin.write('n\n'); });
    child.stderr.on('data', (d) => { out += d; });
    const code = await new Promise((resolve) => { child.on('close', resolve); setTimeout(() => { child.kill(); resolve(-1); }, 600000); });
    check('mate CLI finds the price', code === 0 && /7\.49/.test(out), `${code} ${out.slice(-800)}`);
    check('user tab untouched throughout', b.tabs.active === userTab && b.tabs.list.length === 1);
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
