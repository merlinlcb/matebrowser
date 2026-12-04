'use strict';
// mate://welcome -- first-run wizard: SysMate up? -> hardware + Ollama -> pick a model
// (recommended from SysMate's benchmarks) -> pull with progress -> tool-call self-test ->
// save it as mate's default. Opened automatically until it has been finished once.

const $ = (id) => document.getElementById(id);
let st = null;          // /api/models/status
let pick = null;        // {name, lane}
let tested = null;      // last self-test result

function show(step) {
  document.querySelectorAll('section.step').forEach((s) => { s.hidden = s.id !== 's-' + step; });
  let seen = true;
  document.querySelectorAll('#steps li').forEach((li) => {
    const here = li.dataset.step === step;
    li.className = here ? 'now' : seen ? 'past' : '';
    if (here) seen = false;
  });
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------------ 1: SysMate

async function stepSysmate() {
  show('sysmate');
  $('sysmate-acts').hidden = true;
  $('sysmate-msg').className = 'msg busy';
  $('sysmate-msg').textContent = 'Connecting to SysMate…';
  const r = await MK.call('status');
  if (r.ok) { st = r.data; return stepPc(); }
  $('sysmate-msg').className = 'msg err';
  $('sysmate-msg').textContent = r.down
    ? 'SysMate is not running. It is the service that runs mate and its tools.'
    : `SysMate answered with an error: ${r.error}` + (r.status === 404 ? ' (it may be an older version without model setup)' : '');
  $('sysmate-acts').hidden = false;
}

$('sysmate-retry').onclick = stepSysmate;
$('sysmate-start').onclick = async () => {
  $('sysmate-msg').className = 'msg busy';
  $('sysmate-msg').textContent = 'Starting SysMate…';
  const r = await MK.call('start-sysmate');
  if (!r.ok) { $('sysmate-msg').className = 'msg err'; $('sysmate-msg').textContent = 'Could not start it: ' + r.error; return; }
  for (let i = 0; i < 15; i++) {
    await new Promise((res) => setTimeout(res, 1000));
    const s = await MK.call('status');
    if (s.ok) { st = s.data; return stepPc(); }
  }
  $('sysmate-msg').className = 'msg err';
  $('sysmate-msg').textContent = 'SysMate was started but is not answering yet. Check again in a moment.';
};

// ------------------------------------------------------------------ 2: this computer

function fact(label, value, cls = '') {
  return `<div class="fact"><div class="k">${esc(label)}</div><div class="v ${cls}">${value}</div></div>`;
}

function stepPc() {
  show('pc');
  const hw = st.hardware;
  const o = st.ollama;
  const lanes = [];
  if (o.gpu.up) lanes.push(`${MK.laneName('gpu', st)} (${esc(o.gpu.url.replace(/^https?:\/\//, ''))})`);
  if (o.cpu.up) lanes.push(`CPU lane (${esc(o.cpu.url.replace(/^https?:\/\//, ''))})`);
  let html = fact('Graphics', esc(MK.gpuLine(hw)));
  html += fact('Memory', `${MK.gb(hw.ram_total)} RAM, ${MK.gb(hw.ram_available)} free · ${hw.cpu_threads} CPU threads`);
  html += fact('Disk for models', `${MK.gb(hw.disk_free)} free in <code>${esc(hw.models_dir)}</code>`);
  html += fact('Ollama', lanes.length ? '<span class="ok-text">running</span>: ' + lanes.join(', ')
    : o.binary ? '<span class="err-text">installed but not running</span>' : '<span class="err-text">not found</span>');
  if (st.installed.length) html += fact('Models you have', st.installed.map((m) => esc(m.name)).join(', '));
  if (st.strata.present) {
    html += fact('Strata', st.strata.busy ? 'found, model loaded: mate queues its questions there while it is'
      : 'found, idle: mate queues there whenever Strata is loaded (one heavy model at a time)');
  }
  $('pc-facts').innerHTML = html;

  const miss = $('ollama-missing');
  miss.hidden = !!lanes.length;
  $('pc-next').disabled = !lanes.length;
  if (!lanes.length) {
    const startable = [o.gpu, o.cpu].filter((l) => l.unit_exists);
    miss.innerHTML = startable.length
      ? `Ollama is installed as a service but isn't running. ${startable.map((l) =>
          `<button class="small" data-start="${l.unit === 'ollama-cpu.service' ? 'ollama-cpu' : 'ollama'}">Start ${esc(l.unit)}</button>`).join(' ')}`
      : `mate needs <b>Ollama</b> to run models. Install it from <a href="https://ollama.com/download">ollama.com/download</a>
         (on Linux: <code>curl -fsSL https://ollama.com/install.sh | sh</code>), make sure it is running, then
         press <i>Check again</i>.`;
    miss.querySelectorAll('[data-start]').forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true; btn.textContent = 'Starting…';
        const r = await MK.call('start', { service: btn.dataset.start });
        if (!r.ok) { btn.textContent = r.error; return; }
        st = r.data; stepPc();
      };
    });
  }
}

$('pc-recheck').onclick = stepSysmate;
$('pc-next').onclick = () => stepPick();

// ------------------------------------------------------------------ 3: pick

function stepPick() {
  show('pick');
  const rec = st.recommended;
  $('pick-why').innerHTML = `Recommended for this PC: <b>${esc(rec.name)}</b>, because it ${esc(rec.why)}.`;
  const rows = [];
  for (const c of st.catalog) {
    const tag = c.recommended ? '<span class="badge ok">recommended</span>' : '';
    const fit = st.hardware.gpu ? (c.fits_gpu ? '<span class="badge">fits your GPU</span>' : '<span class="badge warn">too big for your GPU</span>') : '';
    const have = c.installed ? '<span class="badge ok">already installed</span>' : `<span class="badge">${MK.gb(c.download)} download</span>`;
    rows.push({ name: c.name, checked: c.recommended, html: `<b>${esc(c.name)}</b> ${tag} ${have} ${fit}
      <div class="dim">${esc(c.bench)}. ${esc(c.note)}</div>` });
  }
  for (const m of st.installed) {
    if (st.catalog.some((c) => c.name === m.name)) continue;
    const warn = m.warning ? `<span class="badge warn">${esc(m.warning)}</span>` : '';
    rows.push({ name: m.name, checked: false, html: `<b>${esc(m.name)}</b> <span class="badge ok">already installed</span>
      <span class="badge">${MK.gb(m.size)}</span> ${warn}<div class="dim">Not in mate's benchmarks${m.params ? ' · ' + esc(m.params) : ''}.</div>` });
  }
  // keep a previous pick when coming back
  if (pick && rows.some((r) => r.name === pick.name)) rows.forEach((r) => { r.checked = r.name === pick.name; });
  $('pick-list').innerHTML = rows.map((r) => `<label class="choice"><input type="radio" name="m" value="${esc(r.name)}" ${r.checked ? 'checked' : ''}>
    <div>${r.html}</div></label>`).join('');
  $('pick-custom').oninput = () => { if ($('pick-custom').value.trim()) document.querySelectorAll('input[name=m]').forEach((x) => { x.checked = false; }); };
  document.querySelectorAll('input[name=m]').forEach((x) => { x.onchange = () => { $('pick-custom').value = ''; }; });
}

$('pick-back').onclick = () => stepPc();
$('pick-next').onclick = () => {
  const custom = $('pick-custom').value.trim();
  const sel = document.querySelector('input[name=m]:checked');
  const name = custom || (sel && sel.value);
  if (!name) return;
  pick = { name, lane: MK.pullLane(st) };
  const have = st.installed.find((m) => m.name === name && m.lanes.includes(pick.lane));
  if (have) stepTest(); else stepGet();
};

// ------------------------------------------------------------------ 4: download

async function stepGet() {
  show('get');
  $('get-acts').hidden = true;
  const j = await MK.pull(pick.name, pick.lane, $('get-box'));
  if (j.ok) {
    const r = await MK.call('status');
    if (r.ok) st = r.data;
    return stepTest();
  }
  $('get-acts').hidden = false;
}
$('get-retry').onclick = stepGet;
$('get-back').onclick = () => stepPick();

// ------------------------------------------------------------------ 5: test

async function stepTest() {
  show('test');
  $('test-acts').hidden = true;
  tested = await MK.test(pick.name, pick.lane, $('test-box'));
  $('test-acts').hidden = false;
  const passed = tested.ok && tested.data.ok;
  $('test-use').textContent = passed ? 'Use this model' : 'Use it anyway';
  $('test-use').className = passed ? 'primary' : '';
}
$('test-again').onclick = stepTest;
$('test-back').onclick = () => stepPick();
$('test-use').onclick = async () => {
  // The main Ollama is mate's GPU lane (or its only lane on a PC without a GPU). SysMate's
  // CPU lane uses the same model unless a different one is set at mate://models.
  const body = pick.lane === 'gpu' ? { gpu_model: pick.name } : { cpu_model: pick.name };
  body.choice = 'auto';
  const r = await MK.call('prefs', body);
  if (!r.ok) { $('test-box').insertAdjacentHTML('beforeend', `<div class="msg err">${esc(r.error)}</div>`); return; }
  await MK.call('done');
  $('done-msg').textContent = `mate will use ${pick.name} (${MK.laneName(pick.lane, st)}). You can change it any time at mate://models or in the sidebar's model menu.`;
  show('done');
};

$('done-chat').onclick = () => MK.call('open-sidebar');

stepSysmate();
