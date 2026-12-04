'use strict';
// Phase 4 GUI test: a fresh browser profile against a throwaway SysMate (bin/matebrowser-models-gui-test
// starts it on :8771 with its own HOME and an Ollama that has no models). Checks that the first-run
// wizard opens by itself and goes from nothing to a working mate, then drives mate://models.
// REAL=1: the Ollama is a real, empty, CPU-only throwaway instance; the wizard really downloads
// qwen3:4b (~2.5 GB, into the throwaway HOME), really self-tests it, and mate answers a real question.
const { app } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const OUT = process.env.SMOKE_OUT || path.join(os.homedir(), '.cache', 'matebrowser-dev');
const SETUP_HOME = process.env.SETUP_HOME;
const SYSMATE = process.env.SYSMATE_TEST_URL || 'http://127.0.0.1:8771';
const REAL = process.env.REAL === '1';
const PICK = process.env.PICK || 'qwen3:4b';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-models-'));
process.env.XDG_CONFIG_HOME = tmp;
process.env.MATEBROWSER_SOCK = path.join(tmp, 'mb.sock');
fs.mkdirSync(path.join(tmp, 'matebrowser'), { recursive: true });
// a fresh profile: only what the test needs (no setup.modelDone)
fs.writeFileSync(path.join(tmp, 'matebrowser', 'config.json'), JSON.stringify({ sysmate: { url: SYSMATE }, restoreSession: false, adblock: { enabled: false } }));
app.setPath('userData', path.join(tmp, 'matebrowser'));
fs.mkdirSync(OUT, { recursive: true });

const b = require('../src/main/main.js');
const config = require('../src/main/config');
const sysmate = require('../src/main/sysmate');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); }
async function until(fn, ms = 20000, step = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(step); }
  return null;
}
const conf = (...p) => path.join(SETUP_HOME, '.config/sysmate', ...p);

app.whenReady().then(async () => {
  try {
    await until(() => b.win && b.tabs && b.tabs.active);
    const side = (code) => b.win.webContents.executeJavaScript(code);

    // ---------------------------------------------------------- first run opens the wizard
    const opened = await until(() => b.tabs.list.find((x) => x.wc.getURL().startsWith('mate://welcome')), 20000);
    check('fresh profile: mate://welcome opens by itself', opened);
    const t = opened || b.tabs.active;
    await until(() => !t.wc.isLoading());
    const js = (code) => t.wc.executeJavaScript(code);
    const shot = async (name) => { await sleep(350); fs.writeFileSync(path.join(OUT, `p4-${name}.png`), (await t.wc.capturePage()).toPNG()); };
    const visible = (id) => js(`!document.getElementById(${JSON.stringify(id)}).hidden`);
    const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click()`);

    const note = await until(() => side(`!document.getElementById('model-note').classList.contains('hidden') && document.getElementById('model-note-text').textContent`), 40000);
    check('sidebar says mate has no model yet', /can't answer yet/.test(note || ''), note || '');

    check('wizard passes the SysMate step and shows the PC', await until(() => visible('s-pc'), 30000));
    const facts = await js(`document.getElementById('pc-facts').textContent`);
    check('PC facts: graphics, memory, disk, Ollama running', /Graphics/.test(facts) && /RAM/.test(facts) && /free in/.test(facts) && /running/.test(facts),
      facts.replace(/\s+/g, ' ').slice(0, 160));
    await shot('01-pc');

    await click('#pc-next');
    check('pick step', await until(() => visible('s-pick')));
    const rec = await js(`document.querySelector('input[name=m]:checked')?.value`);
    const recWhy = await js(`document.getElementById('pick-why').textContent`);
    check('recommended model pre-selected', rec && recWhy.includes(rec), `${rec}: ${recWhy.slice(0, 110)}`);
    await shot('02-pick');

    // choose the small one (the recommendation on a 16 GB card is gpt-oss:20b, 14 GB)
    await js(`(() => { const r = [...document.querySelectorAll('input[name=m]')].find((x) => x.value === ${JSON.stringify(PICK)}); r.checked = true; r.dispatchEvent(new Event('change')); })()`);
    await click('#pick-next');
    check('download step with a progress bar', await until(() => js(`!!document.querySelector('#get-box .bar')`)));
    let maxPct = 0;
    const gotTest = await until(async () => {
      const w = await js(`document.querySelector('#get-box .bar > div')?.style.width || ''`);
      maxPct = Math.max(maxPct, parseFloat(w) || 0);
      if (REAL && maxPct > 5 && maxPct < 60 && !fs.existsSync(path.join(OUT, 'p4-03-download.png'))) await shot('03-download');
      return visible('s-test');
    }, REAL ? 1800000 : 30000, 400);
    check('download finished → test step', gotTest, `progress seen up to ${maxPct.toFixed(0)}%`);
    if (!REAL) await shot('03-download');
    const testRes = await until(() => js(`(() => { const m = document.querySelector('#test-box .msg'); return m && !m.classList.contains('busy') && m.textContent; })()`), REAL ? 900000 : 30000, 500);
    check('self-test: 2/2 tool calls right', /2\/2 right/.test(testRes || ''), (testRes || '').replace(/\s+/g, ' ').slice(0, 120));
    await shot('04-test');

    await click('#test-use');
    check('done step', await until(() => visible('s-done')));
    check('wizard marked finished in config.json', config.get().setup.modelDone === true);
    const prefs = JSON.parse(fs.readFileSync(conf('models.json'), 'utf8'));
    check('SysMate saved the model as mate\'s default', prefs.gpu_model === PICK, JSON.stringify(prefs));
    await shot('05-done');

    const hidden = await until(() => side(`document.getElementById('model-note').classList.contains('hidden')`), 15000);
    check('sidebar notice gone', hidden);
    await side(`document.getElementById('model').dispatchEvent(new MouseEvent('mousedown'))`);
    const label = await until(() => side(`(() => { const o = document.querySelector('#model option[value=auto]'); return o && o.textContent.includes(${JSON.stringify(PICK)}) && o.textContent; })()`), 15000);
    check('sidebar picker: auto shows the chosen model', label, label || '');
    const manage = await side(`!!document.querySelector('#model option[value=__manage]')`);
    check('sidebar picker has "Manage models…"', manage);
    const title = await side(`document.getElementById('model').title`);
    check('picker tooltip shows headroom', /RAM: .* free/.test(title) && /Loaded:/.test(title), title.replace(/\n/g, ' | '));

    if (REAL) {
      // a real mate turn on the model the wizard just installed
      const frames = [];
      await sysmate.chat('How much disk space is left on this PC?', (f) => frames.push(f));
      const tool = frames.find((f) => f.type === 'tool_call' || f.type === 'tool_result');
      const answer = frames.filter((f) => f.type === 'assistant').map((f) => f.text).join(' ');
      const err = frames.find((f) => f.type === 'error');
      check('REAL: mate answers with a tool on the new model', tool && answer && !err,
        err ? err.text : `${tool && (tool.name || tool.tool)} → ${answer.replace(/\s+/g, ' ').slice(0, 140)}`);
    }

    // ---------------------------------------------------------- mate://models
    b.openInternal('models');
    const m = b.tabs.active;
    await until(() => !m.wc.isLoading() && m.wc.getURL().startsWith('mate://models'));
    const mjs = (code) => m.wc.executeJavaScript(code);
    const mshot = async (name) => fs.writeFileSync(path.join(OUT, `p4-${name}.png`), (await m.wc.capturePage()).toPNG());
    const inst = await until(() => mjs(`(() => { const t = document.getElementById('installed').textContent; return /GPU default/.test(t) && t; })()`));
    check('models: installed list marks the default', inst && inst.includes(PICK), (inst || '').replace(/\s+/g, ' ').slice(0, 120));
    check('models: right-now gauges', await mjs(`document.querySelectorAll('#now .gauge').length >= 1 && /Loaded/.test(document.getElementById('now').textContent)`));
    check('models: picker + lane default selects', await mjs(`!!document.getElementById('choice') && !!document.getElementById('pref-gpu')`));
    check('models: catalog with download buttons', await mjs(`document.querySelectorAll('#catalog [data-pull]').length >= 3`));
    const serveUp = await until(() => mjs(`!!document.getElementById('serve-toggle')`));
    check('models: serve section', serveUp);
    await mjs(`document.getElementById('key-show').click()`);
    const key = await until(() => mjs(`(() => { const k = document.getElementById('key').textContent; return k.startsWith('mate-') && k; })()`));
    check('serve: Show reveals the key', key);
    check('serve: example uses the key and mate-auto', await mjs(`document.getElementById('example').textContent.includes(${JSON.stringify(key || 'x')}) && document.getElementById('example').textContent.includes('mate-auto')`));
    check('key file is mode 600', (fs.statSync(conf('router-key')).mode & 0o777) === 0o600);
    await mjs(`document.getElementById('serve-toggle').click()`);
    const on = await until(() => mjs(`/>on</.test(document.getElementById('serve-box').innerHTML) && document.getElementById('serve-toggle').textContent === 'Turn off'`));
    check('serve: Turn on (stub systemctl)', on && /enable --now mate-router.service/.test(fs.readFileSync(path.join(SETUP_HOME, 'stub', 'calls'), 'utf8')));
    await mjs(`document.getElementById('choice').value = 'auto'`);
    await mshot('06-models');
    await mjs(`document.getElementById('serve').scrollIntoView()`);
    await sleep(300);
    await mshot('07-serve');

    // only welcome/models may call it
    b.openInternal('settings');
    const s = b.tabs.active;
    await until(() => !s.wc.isLoading() && s.wc.getURL().startsWith('mate://settings'));
    const blocked = await s.wc.executeJavaScript(`matePages.invoke('pages:models', 'serve-key').then(() => 'allowed', (e) => e.message)`);
    check('other mate:// pages cannot call model/serve actions', /not allowed/.test(blocked), blocked);
    check('settings links to mate://models', await s.wc.executeJavaScript(`!!document.querySelector('a[href="mate://models/"]')`));
  } catch (err) {
    check('no exception', false, err.stack);
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} passed; screenshots in ${OUT}/p4-*.png`);
  app.exit(passed === results.length ? 0 : 1);
});
