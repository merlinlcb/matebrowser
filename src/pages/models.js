'use strict';
// mate://models -- lanes and headroom right now, which model mate uses (picker + per-lane
// defaults), installed models with fit + self-test, the download library, and the served
// OpenAI-style endpoint (mate-router). All through SysMate's /api/models/* and /api/serve/*.

const $ = (id) => document.getElementById(id);
let st = null;
let serve = null;
let keyShown = '';
let busyLane = false;

function showDown(err) {
  $('down').hidden = false;
  $('down').innerHTML = `${esc(err)}. Start it from the mate sidebar, or check the address in <a href="mate://settings/">Settings</a>.`;
}

async function load(full = true) {
  const r = await MK.call('status');
  if (!r.ok) { showDown(r.error); if (full) $('now').innerHTML = `<div class="empty">${esc(r.error)}</div>`; return; }
  $('down').hidden = true;
  st = r.data;
  renderNow();
  renderInstalled();
  if (full) { renderLanes(); renderCatalog(); }
}

async function loadServe() {
  const r = await MK.call('serve');
  if (!r.ok) { $('serve-box').innerHTML = `<div class="empty">${esc(r.error)}</div>`; return; }
  serve = r.data;
  renderServe();
}

// ------------------------------------------------------------------ right now

function gauge(label, used, total, text) {
  const pct = total ? Math.min(100, (100 * used) / total) : 0;
  const cls = pct > 90 ? 'crit' : pct > 75 ? 'warn' : '';
  return `<div class="item"><div class="main gauge"><div>${esc(label)}</div>
    <div class="bar"><div class="${cls}" style="width:${pct.toFixed(1)}%"></div></div><div class="dim">${text}</div></div></div>`;
}

function renderNow() {
  const hw = st.hardware;
  let html = '';
  if (hw.gpu) {
    const free = hw.gpu.vram_total - hw.gpu.vram_used;
    html += gauge('GPU memory', hw.gpu.vram_used, hw.gpu.vram_total, `${MK.gb(free)} free of ${MK.gb(hw.gpu.vram_total)}`);
  }
  html += gauge('RAM', hw.ram_total - hw.ram_available, hw.ram_total, `${MK.gb(hw.ram_available)} free of ${MK.gb(hw.ram_total)}`);
  const loaded = [];
  for (const [lane, l] of [['gpu', st.ollama.gpu], ['cpu', st.ollama.cpu]]) {
    for (const m of l.loaded) {
      const where = m.size_vram >= m.size * 0.98 ? 'all on the GPU' : m.size_vram > 0
        ? `${Math.round((100 * m.size_vram) / m.size)}% on the GPU` : 'on the CPU';
      loaded.push(`<b>${esc(m.name)}</b> on the ${MK.laneName(lane, st)} (${MK.gb(m.size)}, ${where})`);
    }
  }
  if (st.strata.present && st.strata.busy) {
    loaded.push(`<b>Strata</b> (${esc(st.strata.model)}${st.strata.in_flight ? `, answering ${st.strata.in_flight}` : ''}): mate queues there`);
  }
  html += `<div class="item"><div class="main"><div class="t">Loaded: ${loaded.length ? loaded.join(' · ') : '<span class="dim">nothing (models load on the next question)</span>'}</div>
    <div class="u">${laneSummary()}</div></div></div>`;
  $('now').innerHTML = html;
}

function laneSummary() {
  const o = st.ollama;
  const bits = [];
  bits.push(`${MK.laneName('gpu', st)}: ${o.gpu.up ? 'running' : o.gpu.unit_exists ? 'stopped' : 'not installed'}`);
  if (o.cpu.up || o.cpu.unit_exists) bits.push(`CPU lane: ${o.cpu.up ? 'running' : 'stopped'}`);
  if (st.strata.present) bits.push(`Strata: ${st.strata.up ? (st.strata.busy ? 'loaded' : 'idle') : 'off'}`);
  return esc(bits.join(' · '));
}

// ------------------------------------------------------------------ which model

function choiceLabel(v) {
  if (v === 'auto') return 'auto (mate picks the lane)';
  if (v === 'strata') return 'Strata';
  if (v.startsWith('cpu:')) return `${v.slice(4)} · CPU lane`;
  return `${v} · ${MK.laneName('gpu', st)}`;
}

function renderLanes() {
  const o = st.ollama;
  const gpuNames = o.gpu.models.map((m) => m.name);
  const cpuNames = o.cpu.models.map((m) => m.name);
  const choices = ['auto', ...gpuNames, ...cpuNames.map((n) => 'cpu:' + n), ...(st.strata.present ? ['strata'] : [])];
  if (!choices.includes(st.choice)) choices.push(st.choice);
  const opt = (v, cur, label) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label || v)}</option>`;
  const pinned = st.prefs.pinned || {};
  let html = `<div class="item lane"><div class="main"><div class="t">mate uses</div>
      <div class="u">auto: ${esc(MK.laneName('gpu', st))} normally${o.cpu.up || o.cpu.unit_exists ? ', the CPU lane while a game runs or the GPU is busy' : ''}${st.strata.present ? ', Strata whenever Strata is already loaded' : ''}. Picking a model forces that lane; it still won't load next to another heavy model.</div></div>
      <select id="choice">${choices.map((c) => opt(c, st.choice, choiceLabel(c))).join('')}</select><span class="msg" id="choice-msg"></span></div>`;
  if (o.gpu.up || gpuNames.length) {
    const cur = st.prefs.gpu_model;
    const list = gpuNames.includes(cur) ? gpuNames : [cur, ...gpuNames];
    html += `<div class="item lane"><div class="main"><div class="t">On auto, the ${esc(MK.laneName('gpu', st))} uses</div>
      <div class="u">${pinned.gpu_model ? 'Pinned by SYSMATE_GPU_MODEL in the SysMate service; change it there.' : gpuNames.includes(cur) ? '' : '<span class="err-text">not installed: download it below or pick another</span>'}</div></div>
      <select id="pref-gpu" ${pinned.gpu_model ? 'disabled' : ''}>${list.map((n) => opt(n, cur)).join('')}</select><span class="msg" id="pref-gpu-msg"></span></div>`;
  }
  if (o.cpu.up || o.cpu.unit_exists) {
    const cur = st.prefs.cpu_model;
    const list = cpuNames.includes(cur) ? cpuNames : [cur, ...cpuNames];
    html += `<div class="item lane"><div class="main"><div class="t">On auto, the CPU lane uses</div>
      <div class="u">${pinned.cpu_model ? 'Pinned by SYSMATE_CPU_MODEL in the SysMate service.' : 'Used while a game runs or the GPU is busy, only with enough free RAM.'}</div></div>
      <select id="pref-cpu" ${pinned.cpu_model ? 'disabled' : ''}>${list.map((n) => opt(n, cur)).join('')}</select><span class="msg" id="pref-cpu-msg"></span></div>`;
  }
  $('lanes').innerHTML = html;
  $('choice').onchange = async (e) => {
    const r = await MK.call('choose', { model: e.target.value });
    msg($('choice-msg'), r.ok ? 'saved' : r.error, r.ok ? 'ok' : 'err');
    if (r.ok) st.choice = e.target.value;
  };
  for (const [id, key] of [['pref-gpu', 'gpu_model'], ['pref-cpu', 'cpu_model']]) {
    const el = $(id);
    if (!el) continue;
    el.onchange = async () => {
      const r = await MK.call('prefs', { [key]: el.value });
      msg($(id + '-msg'), r.ok ? 'saved' : r.error, r.ok ? 'ok' : 'err');
      if (r.ok) load();
    };
  }
}

function msg(el, text, kind = '') {
  el.className = 'msg ' + kind;
  el.textContent = text;
}

// ------------------------------------------------------------------ installed

function fitBadge(f, laneLabel) {
  if (!f) return '';
  if (f.loaded) return `<span class="badge ok" title="${esc(f.why)}">${laneLabel}: loaded</span>`;
  if (f.now) return `<span class="badge ok" title="${esc(f.why)}">${laneLabel}: fits now</span>`;
  if (f.ever === false) return `<span class="badge warn" title="${esc(f.why)}">${laneLabel}: too big</span>`;
  return `<span class="badge warn" title="${esc(f.why)}">${laneLabel}: not now (${esc(f.why)})</span>`;
}

function renderInstalled() {
  if (!st.installed.length) {
    $('installed').innerHTML = '<div class="empty">No models yet. Download one below, or run the setup wizard.</div>';
    return;
  }
  $('installed').innerHTML = st.installed.map((m) => {
    const inUse = [m.name === st.prefs.gpu_model && m.lanes.includes('gpu') ? 'GPU default' : '',
      m.name === st.prefs.cpu_model && m.lanes.includes('cpu') ? 'CPU default' : ''].filter(Boolean);
    return `<div class="item"><div class="main">
      <div class="t"><b>${esc(m.name)}</b> ${inUse.map((x) => `<span class="badge ok">${x}</span>`).join(' ')}
        ${m.warning ? `<span class="badge warn">${esc(m.warning)}</span>` : ''}
        ${m.tools ? '' : '<span class="badge warn">no tool calling</span>'}</div>
      <div class="u">${MK.gb(m.size)}${m.params ? ' · ' + esc(m.params) : ''} ·
        ${fitBadge(m.gpu, MK.laneName('gpu', st))} ${fitBadge(m.cpu, 'CPU lane')}</div></div>
      <div class="acts"><button class="small" data-test="${esc(m.name)}" data-lane="${m.lanes.includes('gpu') ? 'gpu' : 'cpu'}">Test</button></div></div>`;
  }).join('');
  $('installed').querySelectorAll('[data-test]').forEach((b) => {
    b.onclick = async () => {
      if (busyLane) return;
      busyLane = true;
      document.querySelectorAll('[data-test]').forEach((x) => { x.disabled = true; });
      await MK.test(b.dataset.test, b.dataset.lane, $('test-box'));
      busyLane = false;
      load(false);
    };
  });
}

// ------------------------------------------------------------------ catalog + pull

function renderCatalog() {
  $('catalog').innerHTML = st.catalog.map((c) => `<div class="item"><div class="main">
      <div class="t"><b>${esc(c.name)}</b> ${c.recommended ? '<span class="badge ok">recommended for this PC</span>' : ''}
        ${st.hardware.gpu ? (c.fits_gpu ? '<span class="badge">fits your GPU</span>' : '<span class="badge warn">too big for your GPU</span>') : ''}</div>
      <div class="u" title="${esc(c.note)}">${esc(c.bench)} · ${esc(c.note)}</div></div>
      <div class="meta">${MK.gb(c.download)}</div>
      <div class="acts">${c.installed ? '<span class="badge ok">installed</span>'
        : `<button class="small" data-pull="${esc(c.name)}">Download</button>`}</div></div>`).join('');
  const lanes = [['gpu', st.ollama.gpu], ['cpu', st.ollama.cpu]].filter(([, l]) => l.up);
  $('custom-lane').innerHTML = lanes.map(([id]) => `<option value="${id}">into the ${esc(MK.laneName(id, st))}</option>`).join('');
  $('custom-lane').hidden = lanes.length < 2;
  $('catalog').querySelectorAll('[data-pull]').forEach((b) => { b.onclick = () => pull(b.dataset.pull, MK.pullLane(st)); });
  if (st.pull && st.pull.model && !st.pull.done) pull(st.pull.model, st.pull.lane, true);
}

async function pull(name, lane, resume = false) {
  if (!lane) { $('pull-box').hidden = false; $('pull-box').innerHTML = '<div class="msg err">Ollama isn\'t running.</div>'; return; }
  document.querySelectorAll('[data-pull], #custom-pull').forEach((x) => { x.disabled = true; });
  let j;
  if (resume) {
    // a pull started earlier (e.g. by the wizard) is still running: just follow it
    $('pull-box').hidden = false;
    $('pull-box').innerHTML = `<div class="msg busy">Downloading ${esc(name)}…</div>`;
    for (;;) {
      const r = await MK.call('pull-status');
      if (!r.ok || r.data.done) { j = r.data || {}; break; }
      const p = r.data.total ? ` ${MK.gb(r.data.completed)} of ${MK.gb(r.data.total)}` : '';
      $('pull-box').innerHTML = `<div class="msg busy">Downloading ${esc(name)}: ${esc(r.data.status)}${p}</div>`;
      await new Promise((res) => setTimeout(res, 1000));
    }
  } else {
    j = await MK.pull(name, lane, $('pull-box'));
  }
  document.querySelectorAll('[data-pull], #custom-pull').forEach((x) => { x.disabled = false; });
  if (j.ok) {
    $('pull-box').insertAdjacentHTML('beforeend', `<div class="row" style="margin-top:8px"><button class="small primary" id="pulled-test">Test ${esc(name)}</button></div>`);
    $('pulled-test').onclick = () => MK.test(name, lane, $('test-box')).then(() => load(false));
  }
  load();
}

$('custom-pull').onclick = () => {
  const name = $('custom').value.trim();
  if (name) pull(name, $('custom-lane').value || MK.pullLane(st));
};

// ------------------------------------------------------------------ serve

const BIND_LABEL = { '127.0.0.1': 'this computer only (127.0.0.1)', '0.0.0.0': 'all networks (0.0.0.0)' };

function renderServe() {
  const s = serve;
  if (!s.unit_exists) {
    $('serve-box').innerHTML = `<div class="empty">mate-router isn't installed for this user (${esc(s.unit)}). The installer sets it up.</div>`;
    return;
  }
  const url = s.urls[0] || '';
  const binds = s.bind_choices.includes(s.host) ? s.bind_choices : [s.host, ...s.bind_choices];
  $('serve-box').innerHTML = `
    <div class="kv"><div class="k">Status</div><div class="row">
      ${s.active ? '<span class="badge ok">on</span>' : '<span class="badge">off</span>'}
      <span class="dim">${s.enabled ? 'starts with your session' : 'doesn\'t start on its own'}</span>
      <span style="flex:1"></span>
      <button class="small ${s.active ? '' : 'primary'}" id="serve-toggle">${s.active ? 'Turn off' : 'Turn on'}</button></div></div>
    <div class="kv"><div class="k">Listen on</div><div class="row">
      <select id="serve-host">${binds.map((h) => `<option value="${esc(h)}" ${h === s.host ? 'selected' : ''}>${esc(BIND_LABEL[h] || h + ' (this address only)')}</option>`).join('')}</select>
      port <input id="serve-port" type="number" min="1024" max="65535" value="${s.port}" style="width:100px"></div></div>
    <div class="kv"><div class="k">API key</div><div>
      <label class="switch"><input type="checkbox" id="serve-require" ${s.require_key ? 'checked' : ''}> also require it from apps on this computer</label>
      <div class="hint">Apps on other machines always need the key. Apps that reach mate through an SSH tunnel count as this computer.</div></div></div>
    <div class="kv"><div class="k"></div><div class="row"><button class="small primary" id="serve-save">Save</button><span class="msg" id="serve-msg"></span></div></div>
    <div class="kv"><div class="k">Key</div><div class="row">
      <span class="keybox" id="key">${keyShown ? esc(keyShown) : '••••••••••••••••'}</span>
      <button class="small" id="key-show">${keyShown ? 'Hide' : 'Show'}</button>
      <button class="small" id="key-copy">Copy</button>
      <button class="small danger" id="key-rotate">New key…</button><span class="msg" id="key-msg"></span></div></div>
    <div class="kv"><div class="k">Base URL</div><div>${s.urls.length ? s.urls.map((u) => `<div class="row"><code>${esc(u)}</code>
      <button class="small" data-copy="${esc(u)}">Copy</button></div>`).join('') : '<span class="dim">no address</span>'}
      <div class="hint">OpenAI-compatible. Model name: <code>${esc(s.model)}</code> (mate's lane policy picks the real model).</div></div></div>
    <div class="kv"><div class="k">Example</div><pre class="example" id="example"></pre></div>
    <div class="kv"><div class="k"></div><div class="row"><button class="small" id="serve-test">Test it</button><span class="msg" id="test-msg"></span></div></div>`;
  renderExample(url);

  $('serve-toggle').onclick = () => saveServe({ enabled: !s.active });
  $('serve-save').onclick = () => saveServe({
    host: $('serve-host').value, port: Number($('serve-port').value), require_key: $('serve-require').checked,
  });
  $('key-show').onclick = async () => {
    if (keyShown) { keyShown = ''; renderServe(); return; }
    const r = await MK.call('serve-key');
    if (r.ok) { keyShown = r.data.key; renderServe(); } else msg($('key-msg'), r.error, 'err');
  };
  $('key-copy').onclick = async () => {
    const r = keyShown ? { ok: true, data: { key: keyShown } } : await MK.call('serve-key');
    if (!r.ok) { msg($('key-msg'), r.error, 'err'); return; }
    await navigator.clipboard.writeText(r.data.key);
    msg($('key-msg'), 'copied', 'ok');
  };
  $('key-rotate').onclick = async () => {
    const btn = $('key-rotate');
    if (!btn.dataset.sure) {
      btn.dataset.sure = '1';
      btn.textContent = 'Make a new key (apps using the old one stop working)';
      return;
    }
    const r = await MK.call('serve-rotate');
    if (!r.ok) { msg($('key-msg'), r.error, 'err'); return; }
    keyShown = r.data.key;
    renderServe();
    msg($('key-msg'), 'new key made', 'ok');
  };
  $('serve-test').onclick = async () => {
    msg($('test-msg'), 'asking the endpoint for its models…', 'busy');
    const r = await MK.call('serve-test');
    if (!r.ok) { msg($('test-msg'), r.error, 'err'); return; }
    const d = r.data;
    msg($('test-msg'), d.ok ? `works: ${d.url} lists ${d.models.join(', ')} (${d.ms} ms)` : `${d.url}: ${d.error}`, d.ok ? 'ok' : 'err');
  };
  $('serve-box').querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async () => { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; };
  });
}

function renderExample(url) {
  const key = keyShown || '<your key>';
  const u = url || 'http://127.0.0.1:' + serve.port + '/v1';
  $('example').textContent =
`curl ${u}/chat/completions \\
  -H "Authorization: Bearer ${key}" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${serve.model}", "messages": [{"role": "user", "content": "Hello"}]}'

# Python (pip install openai)
from openai import OpenAI
client = OpenAI(base_url="${u}", api_key="${key}")
reply = client.chat.completions.create(model="${serve.model}",
    messages=[{"role": "user", "content": "Hello"}])
print(reply.choices[0].message.content)`;
}

async function saveServe(body) {
  msg($('serve-msg'), 'saving…', 'busy');
  const r = await MK.call('serve-set', body);
  if (!r.ok) { msg($('serve-msg'), r.error, 'err'); return; }
  serve = r.data;
  renderServe();
  msg($('serve-msg'), 'saved', 'ok');
}

load().then(loadServe).then(() => { if (location.hash === '#serve') $('serve').scrollIntoView(); });
setInterval(() => { if (!document.hidden && st) load(false); }, 5000);
