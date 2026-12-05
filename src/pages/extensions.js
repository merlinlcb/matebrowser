'use strict';

const $ = (id) => document.getElementById(id);
const call = (action, payload) => api.invoke('pages:extensions', action, payload);

function say(text, kind = '') {
  $('msg').textContent = text || '';
  $('msg').className = kind;
}

function row(e) {
  const el = document.createElement('div');
  el.className = 'item ext-item' + (e.enabled ? '' : ' off');
  el.dataset.key = e.key;
  const tag = e.source === 'firefox' ? '<span class="tag ff">Firefox</span>'
    : e.source === 'unpacked' ? '<span class="tag">unpacked</span>' : '';
  el.innerHTML = `
    <div class="ico-host"></div>
    <div class="main">
      <div class="t"><b>${esc(e.name)}</b> <span class="meta">${esc(e.version || '')}</span>${tag}${e.mv === 2 ? '<span class="tag">MV2</span>' : ''}</div>
      ${e.description ? `<div class="d">${esc(e.description)}</div>` : ''}
      ${e.permissions.length ? `<div class="perm">Can: ${esc(e.permissions.join(' · '))}</div>` : ''}
      ${e.notes.map((n) => `<div class="note">${esc(n)}</div>`).join('')}
      ${e.error ? `<div class="err">Couldn't load: ${esc(e.error)}</div>` : ''}
    </div>
    <div class="acts">
      ${e.options ? '<button class="small" data-a="options">Options</button>' : ''}
      ${e.homepage ? '<button class="small ghost" data-a="home">Page</button>' : ''}
      <button class="small danger" data-a="remove">Remove</button>
      <label class="switch" title="${e.enabled ? 'Turn off' : 'Turn on'}"><input type="checkbox" data-a="toggle" ${e.enabled ? 'checked' : ''}></label>
    </div>`;
  const host = el.querySelector('.ico-host');
  if (e.icon) {
    const img = document.createElement('img');
    img.className = 'ico';
    img.src = e.icon;
    img.alt = '';
    host.appendChild(img);
  } else {
    const t = letterTile('https://' + encodeURIComponent((e.name || '?').toLowerCase()) + '.x');
    t.classList.add('ico');
    host.appendChild(t);
  }
  el.querySelector('[data-a="toggle"]').onchange = async (ev) => {
    const r = await call('enable', { key: e.key, on: ev.target.checked });
    if (!r.ok) say(r.error, 'bad');
  };
  el.querySelector('[data-a="remove"]').onclick = async () => {
    const r = await call('remove', { key: e.key });
    if (r.ok) say(`Removed ${e.name}.`, 'good');
  };
  const o = el.querySelector('[data-a="options"]');
  if (o) o.onclick = () => call('options', { key: e.key });
  const h = el.querySelector('[data-a="home"]');
  if (h) h.onclick = () => window.open(e.homepage);
  return el;
}

async function load() {
  const r = await call('list');
  const out = $('out');
  if (!r.ok) { out.innerHTML = `<div class="empty">${esc(r.error)}</div>`; setTimeout(load, 800); return; }
  $('auto').checked = r.autoUpdate;
  out.innerHTML = '';
  if (!r.list.length) { out.innerHTML = '<div class="empty">No extensions yet.</div>'; return; }
  r.list.sort((a, b) => a.name.localeCompare(b.name)).forEach((e) => out.appendChild(row(e)));
}

async function add(kind) {
  const input = $(kind === 'chrome' ? 'cws-input' : 'ff-input');
  const btn = $(kind === 'chrome' ? 'cws-add' : 'ff-add');
  if (!input.value.trim()) { input.focus(); return; }
  btn.disabled = true;
  say(kind === 'chrome' ? 'Downloading from the Chrome Web Store…' : 'Downloading from addons.mozilla.org…');
  try {
    const r = await call(kind === 'chrome' ? 'install-chrome' : 'install-firefox', { input: input.value });
    if (r.ok) { say(`Added ${r.name}.`, 'good'); input.value = ''; }
    else say(r.cancelled ? 'Cancelled.' : r.error, r.cancelled ? '' : 'bad');
  } finally {
    btn.disabled = false;
  }
}

$('cws-add').onclick = () => add('chrome');
$('ff-add').onclick = () => add('firefox');
$('cws-input').onkeydown = (e) => { if (e.key === 'Enter') add('chrome'); };
$('ff-input').onkeydown = (e) => { if (e.key === 'Enter') add('firefox'); };
$('cws-open').onclick = () => call('open-store');
$('ff-open').onclick = () => call('open-amo');
$('unpacked').onclick = async () => {
  const r = await call('add-unpacked');
  if (r.ok) say(`Loaded ${r.name}.`, 'good');
  else if (!r.cancelled) say(r.error, 'bad');
};
$('auto').onchange = async (e) => {
  await call('auto-update', { on: e.target.checked });
  say('Saved. Takes effect the next time Mate Browser starts.');
};
$('updates').onclick = async () => {
  say('Checking…');
  const r = await call('updates');
  if (!r.ok) { say(r.error, 'bad'); return; }
  const ff = r.firefoxUpdates || [];
  say(ff.length
    ? `Chrome Web Store extensions are up to date. Firefox updates: ${ff.map((u) => `${u.name} ${u.version}`).join(', ')} — paste its link above again to update.`
    : 'Everything is up to date.', 'good');
};

api.onChanged((kind) => { if (kind === 'extensions') load(); });
if (location.hash === '#firefox') setTimeout(() => $('ff-input').focus(), 50);
load();
