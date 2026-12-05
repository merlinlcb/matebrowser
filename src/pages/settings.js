'use strict';

const $ = (id) => document.getElementById(id);
let info = null;

function flash() {
  $('saved').hidden = false;
  clearTimeout(flash.t);
  flash.t = setTimeout(() => { $('saved').hidden = true; }, 1400);
}

async function set(patch) {
  await api.invoke('pages:config-set', patch);
  flash();
  load();
}

async function load() {
  info = await api.invoke('pages:config');
  const c = info.config;
  $('engine').innerHTML = Object.entries(info.engines)
    .map(([k, e]) => `<option value="${esc(k)}">${esc(e.name)}</option>`).join('');
  $('engine').value = c.search.engine;
  if (document.activeElement !== $('homepage')) $('homepage').value = c.homepage;
  $('restore').checked = c.restoreSession;
  $('adblock').checked = c.adblock.enabled;
  $('adblock-info').textContent = info.adblock.active ? `${info.adblock.blocked} requests blocked this session` : (c.adblock.enabled ? 'loading filter lists…' : '');
  $('dl-dir').textContent = c.downloads.dir || 'System Downloads folder';
  if (document.activeElement !== $('sysmate')) $('sysmate').value = c.sysmate.url;
  const a = c.agent || {};
  if (document.activeElement !== $('deny')) $('deny').value = (a.denyDomains || []).join('\n');
  if (document.activeElement !== $('allow')) $('allow').value = (a.allowDomains || []).join('\n');
  $('max-spaces').value = a.maxSpaces || 4;
  $('about').textContent = `Mate Browser ${info.versions.app} · Electron ${info.versions.electron} · Chromium ${info.versions.chrome}`;
  $('cfg-file').textContent = info.file;
  $('data-dir').textContent = info.dataDir;
}

$('engine').onchange = (e) => set({ search: { engine: e.target.value } });
$('homepage').onchange = (e) => set({ homepage: e.target.value.trim() || 'mate://newtab' });
$('restore').onchange = (e) => set({ restoreSession: e.target.checked });
$('adblock').onchange = (e) => set({ adblock: { enabled: e.target.checked } });
$('sysmate').onchange = (e) => set({ sysmate: { url: e.target.value.trim() } });
$('dl-pick').onclick = async () => { const d = await api.invoke('pages:pick-dir'); if (d) set({ downloads: { dir: d } }); };
$('dl-reset').onclick = () => set({ downloads: { dir: '' } });
const lines = (v) => v.split(/[\n,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
$('deny').onchange = (e) => set({ agent: { denyDomains: lines(e.target.value) } });
$('allow').onchange = (e) => set({ agent: { allowDomains: lines(e.target.value) } });
$('max-spaces').onchange = (e) => set({ agent: { maxSpaces: Number(e.target.value) } });
$('clear-cache').onclick = () => api.invoke('pages:clear-data', 'cache');
$('clear-cookies').onclick = () => api.invoke('pages:clear-data', 'cookies');

async function loadImport() {
  const list = await api.invoke('pages:import', 'list');
  const sel = $('imp-profile');
  sel.innerHTML = list.length
    ? list.map((p) => `<option value="${esc(p.id)}">${esc(p.browser)}: ${esc(p.profile)}${p.cookies ? '' : ' (no cookies)'}${p.bookmarks ? '' : ' (no bookmarks)'}</option>`).join('')
    : '<option value="">No Chrome, Chromium or Brave profile found</option>';
  $('imp-run').disabled = !list.length;
}
$('imp-run').onclick = async () => {
  const what = { id: $('imp-profile').value, bookmarks: $('imp-bookmarks').checked, cookies: $('imp-cookies').checked };
  if (!what.bookmarks && !what.cookies) return;
  $('imp-run').disabled = true;
  $('imp-msg').textContent = 'Importing…';
  const r = await api.invoke('pages:import', 'run', what);
  $('imp-run').disabled = false;
  if (!r.ok) { $('imp-msg').textContent = 'Import failed: ' + r.error; return; }
  const parts = [];
  if (what.bookmarks) parts.push(`${r.bookmarks} bookmark(s)` + (r.bookmarksSkipped ? ` (${r.bookmarksSkipped} already here)` : ''));
  if (what.cookies) {
    parts.push(`${r.cookies} cookie(s)`);
    if (r.cookiesFailed) parts.push(`${r.cookiesFailed} couldn't be decrypted` + (r.keyring ? '' : ' (the keyring had no password for that browser, or it is locked)'));
  }
  $('imp-msg').textContent = 'Imported ' + parts.join(', ') + '.';
};

load();
loadImport();
if (location.hash) setTimeout(() => document.querySelector(location.hash)?.scrollIntoView(), 50);
