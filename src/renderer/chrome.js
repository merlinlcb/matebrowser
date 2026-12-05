'use strict';
// Browser chrome: tab strip, toolbar, address bar, find bar, layout reporting.

const $ = (id) => document.getElementById(id);
const invoke = window.mb.invoke;

let snap = { tabs: [], active: null };
let ui = { sidebar: { open: true, width: 400 } };

/* ------------------------------------------------------------------ *
 * layout: tell main where the page view goes
 * ------------------------------------------------------------------ */
function reportLayout() {
  const r = $('content').getBoundingClientRect();
  invoke('layout:content', { x: r.left, y: r.top, width: r.width, height: r.height });
}
new ResizeObserver(reportLayout).observe($('content'));
window.addEventListener('resize', reportLayout);

/* ------------------------------------------------------------------ *
 * tab strip
 * ------------------------------------------------------------------ */
let dragId = null;

function renderTabs() {
  const host = $('tabs');
  const activeId = snap.active ? snap.active.id : null;
  // reuse nodes by id so hover/drag state survives updates
  const existing = new Map(Array.from(host.children).map((el) => [Number(el.dataset.id), el]));
  const frag = document.createDocumentFragment();
  for (const t of snap.tabs) {
    let el = existing.get(t.id);
    if (!el) el = makeTab(t.id);
    existing.delete(t.id);
    el.classList.toggle('active', t.id === activeId);
    el.title = t.title + (t.url ? '\n' + t.url : '');
    el.querySelector('.title').textContent = t.title;
    const fav = el.querySelector('.fav');
    const favKey = t.loading ? 'loading' : (t.favicon || (t.url.startsWith('mate:') || !t.url ? 'internal' : 'globe'));
    if (fav.dataset.key !== favKey) {
      fav.dataset.key = favKey;
      if (t.loading) fav.innerHTML = '<span class="spin"></span>';
      else if (t.favicon) {
        fav.innerHTML = '';
        const img = document.createElement('img');
        img.src = t.favicon;
        img.onerror = () => { fav.innerHTML = icon('globe'); };
        fav.appendChild(img);
      } else fav.innerHTML = icon(favKey);
    }
    const audio = el.querySelector('.audio');
    audio.classList.toggle('hidden', !(t.audible || t.muted));
    audio.innerHTML = icon(t.muted ? 'muted' : 'audio');
    frag.appendChild(el);
  }
  host.innerHTML = '';
  host.appendChild(frag);
  sizeTabs();
}

function makeTab(id) {
  const el = document.createElement('div');
  el.className = 'tab';
  el.dataset.id = id;
  el.draggable = true;
  el.innerHTML = '<span class="fav"></span><span class="title"></span><span class="audio hidden"></span>' +
                 '<button class="x" title="Close tab (Ctrl+W)">' + icon('close') + '</button>';
  el.addEventListener('mousedown', (e) => {
    if (e.button === 0 && !e.target.closest('.x')) invoke('tab:activate', id);
  });
  el.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); invoke('tab:close', id); } });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); invoke('tab:menu', id); });
  el.querySelector('.x').addEventListener('click', (e) => { e.stopPropagation(); invoke('tab:close', id); });
  el.addEventListener('dragstart', (e) => { dragId = id; e.dataTransfer.effectAllowed = 'move'; });
  el.addEventListener('dragover', (e) => { if (dragId !== null) { e.preventDefault(); el.classList.add('drag-over'); } });
  el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('drag-over');
    if (dragId === null || dragId === id) return;
    const to = snap.tabs.findIndex((t) => t.id === id);
    invoke('tab:move', dragId, to);
    dragId = null;
  });
  el.addEventListener('dragend', () => { dragId = null; });
  return el;
}

function sizeTabs() {
  const host = $('tabs');
  const avail = $('tabstrip').clientWidth - 60;
  const n = Math.max(1, snap.tabs.length);
  const w = Math.max(44, Math.min(220, Math.floor(avail / n) - 2));
  host.querySelectorAll('.tab').forEach((el) => {
    el.style.width = w + 'px';
    el.style.flexBasis = w + 'px';
    el.classList.toggle('narrow', w < 90);
  });
}
window.addEventListener('resize', sizeTabs);

/* ------------------------------------------------------------------ *
 * toolbar
 * ------------------------------------------------------------------ */
function renderToolbar() {
  const a = snap.active;
  $('back').disabled = !a || !a.canBack;
  $('forward').disabled = !a || !a.canForward;
  const loading = a && a.loading;
  $('reload').dataset.icon = loading ? 'stop' : 'reload';
  $('reload').title = loading ? 'Stop (Esc)' : 'Reload (Ctrl+R)';
  $('reload').innerHTML = icon(loading ? 'stop' : 'reload');
  $('star').classList.toggle('on', Boolean(a && a.bookmarked));
  $('star').classList.toggle('hidden', !a || a.internal);
  const z = a ? a.zoom : 100;
  $('zoom').classList.toggle('hidden', z === 100);
  $('zoom').textContent = z + '%';
  const si = $('site-icon');
  const iconName = !a || a.internal ? 'search' : a.secure ? 'lock' : a.url.startsWith('http:') ? 'warn' : 'globe';
  si.innerHTML = icon(iconName);
  si.className = a && a.secure ? 'secure' : '';
  si.title = !a || a.internal ? '' : a.secure ? 'Secure connection (HTTPS)' : a.url.startsWith('http:') ? 'Not secure (plain HTTP)' : '';
  if (!omni.editing) setAddress(a ? a.url : '');
  document.title = (snap.tabs.find((t) => a && t.id === a.id) || {}).title || 'Mate Browser';
}

function setAddress(url) {
  const el = $('address');
  if (document.activeElement === el && omni.editing) return;
  el.value = url;
}

$('back').onclick = () => invoke('tab:back');
$('forward').onclick = () => invoke('tab:forward');
$('reload').onclick = (e) => {
  if (snap.active && snap.active.loading) invoke('tab:stop');
  else invoke('tab:reload', e.shiftKey);
};
$('home').onclick = () => invoke('tab:home');
$('newtab').onclick = () => invoke('tab:new');
$('star').onclick = () => invoke('tab:bookmark');
$('zoom').onclick = () => invoke('tab:zoom', 0);
$('downloads').onclick = () => invoke('open:internal', 'downloads');
$('menu').onclick = () => {
  const r = $('menu').getBoundingClientRect();
  invoke('menu:main', r.right - 220, r.bottom + 2);
};
$('ext-btn').onclick = () => {
  const r = $('ext-btn').getBoundingClientRect();
  invoke('menu:extensions', r.right - 240, r.bottom + 2);
};

/* ------------------------------------------------------------------ *
 * extension action buttons (popups open as small windows from main)
 * ------------------------------------------------------------------ */
const ext = window.mbExt;
let extTimer = null;
function renderExtActions() {
  clearTimeout(extTimer);
  extTimer = setTimeout(async () => {
    let st;
    try { st = await ext.getState(); } catch { return; }
    const host = $('ext-actions');
    const tabId = st.activeTabId == null ? -1 : st.activeTabId;
    const keep = new Set();
    for (const a of st.actions || []) {
      keep.add(a.id);
      let el = host.querySelector(`[data-id="${a.id}"]`);
      if (!el) {
        el = document.createElement('button');
        el.className = 'ext';
        el.dataset.id = a.id;
        const fire = (eventType) => {
          const r = el.getBoundingClientRect();
          ext.activate({ eventType, extensionId: a.id, tabId: Number(el.dataset.tab),
            anchorRect: { x: r.left, y: r.top, width: r.width, height: r.height } }).catch(() => {});
        };
        el.addEventListener('click', () => fire('click'));
        el.addEventListener('contextmenu', (e) => { e.preventDefault(); fire('contextmenu'); });
        host.appendChild(el);
      }
      const info = { ...(tabId > -1 && a.tabs ? a.tabs[tabId] : {}), ...a };
      el.dataset.tab = String(tabId);
      el.title = typeof info.title === 'string' ? info.title : '';
      el.dataset.letter = (el.title || '?').charAt(0);
      const q = new URLSearchParams({ tabId: String(tabId), partition: ext.partition });
      if (info.iconModified) q.append('t', info.iconModified);
      const url = `crx://extension-icon/${a.id}/32/2?${q}`;
      if (el.dataset.icon !== url) {
        el.dataset.icon = url;
        const img = new Image();
        img.onload = () => { el.classList.remove('no-icon'); el.style.backgroundImage = `url("${url}")`; };
        img.onerror = () => { el.classList.add('no-icon'); el.style.backgroundImage = ''; };
        img.src = url;
      }
      let badge = el.querySelector('.badge');
      if (info.text) {
        if (!badge) { badge = document.createElement('span'); badge.className = 'badge'; el.appendChild(badge); }
        badge.textContent = info.text;
        badge.style.backgroundColor = info.color || '#666';
      } else if (badge) badge.remove();
    }
    for (const el of [...host.children]) if (!keep.has(el.dataset.id)) el.remove();
  }, 60);
}
ext.onUpdate(renderExtActions);
window.mb.on('ui:tab-activated', renderExtActions);

$('tabstrip').addEventListener('dblclick', (e) => { if (e.target.id === 'tabstrip' || e.target.classList.contains('drag-space')) invoke('tab:new'); });

window.mb.on('tabs:state', (s) => { snap = s; renderTabs(); renderToolbar(); });
window.mb.on('ui:tab-activated', () => { omni.editing = false; closeFind(false); });
window.mb.on('ui:fullscreen', (on) => { document.body.classList.toggle('fullscreen', on); reportLayout(); });

window.mb.on('downloads:summary', (d) => {
  $('downloads').classList.remove('hidden');
  $('downloads').classList.toggle('on', d.active > 0);
  $('dl-ring').style.setProperty('--p', d.active && d.progress >= 0 ? d.progress : 0);
  $('downloads').title = d.active ? `${d.active} download(s) in progress (Ctrl+J)` : 'Downloads (Ctrl+J)';
});

/* ------------------------------------------------------------------ *
 * address bar with history suggestions + inline completion
 * ------------------------------------------------------------------ */
const omni = { editing: false, items: [], selected: -1, typed: '', seq: 0 };
const address = $('address');

address.addEventListener('focus', () => { setTimeout(() => address.select(), 0); });
address.addEventListener('blur', () => {
  setTimeout(() => {
    if (document.activeElement === address) return;
    hideSuggestions();
    omni.editing = false;
    setAddress(snap.active ? snap.active.url : '');
  }, 180);
});

address.addEventListener('input', async (e) => {
  omni.editing = true;
  const typing = e.inputType && e.inputType.startsWith('insert');
  const value = address.value;
  const caretAtEnd = address.selectionStart === value.length;
  omni.typed = value;
  omni.selected = -1;
  const seq = ++omni.seq;
  const res = await invoke('omnibox:suggest', value);
  if (seq !== omni.seq) return; // stale
  omni.items = res.items;
  if (typing && caretAtEnd && res.autofill && res.autofill.toLowerCase().startsWith(value.toLowerCase()) &&
      res.autofill.length > value.length && address.value === value) {
    address.value = value + res.autofill.slice(value.length);
    address.setSelectionRange(value.length, address.value.length);
  }
  showSuggestions();
});

address.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!omni.items.length) return;
    e.preventDefault();
    const n = omni.items.length;
    omni.selected = e.key === 'ArrowDown' ? (omni.selected + 1) % n : (omni.selected - 1 + n) % n;
    const it = omni.items[omni.selected];
    address.value = it.type === 'search' ? omni.typed : it.url;
    showSuggestions();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const it = omni.selected >= 0 ? omni.items[omni.selected] : null;
    go(it ? it.url : address.value, e.altKey);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    if (omni.items.length) { hideSuggestions(); address.value = omni.typed || address.value; return; }
    omni.editing = false;
    setAddress(snap.active ? snap.active.url : '');
    address.select();
  }
});

function go(target, newTab) {
  if (!target.trim()) return;
  hideSuggestions();
  omni.editing = false;
  if (newTab) invoke('tab:new', null).then(() => invoke('tab:navigate', target));
  else invoke('tab:navigate', target);
}

function showSuggestions() {
  if (!omni.items.length || document.activeElement !== address) return hideSuggestions();
  const r = $('omnibox').getBoundingClientRect();
  invoke('omnibox:show', { x: r.left, y: r.bottom + 3, width: r.width }, omni.items, omni.selected);
}
function hideSuggestions() {
  omni.items = [];
  omni.selected = -1;
  invoke('omnibox:hide');
}
window.mb.on('omnibox:picked', (i) => { const it = omni.items[i]; if (it) go(it.url, false); });

window.mb.on('ui:focus-address', () => {
  address.focus();
  address.select();
});

/* ------------------------------------------------------------------ *
 * find in page
 * ------------------------------------------------------------------ */
const findInput = $('find-input');
function openFind() {
  $('findbar').classList.remove('hidden');
  findInput.focus();
  findInput.select();
  if (findInput.value) invoke('find:start', findInput.value, true, false);
}
function closeFind(focusPage = true) {
  if ($('findbar').classList.contains('hidden')) return;
  $('findbar').classList.add('hidden');
  $('find-count').textContent = '';
  invoke('find:stop');
  if (focusPage) invoke('tab:focus');
}
function findStep(dir) {
  if ($('findbar').classList.contains('hidden')) return openFind();
  if (findInput.value) invoke('find:start', findInput.value, dir > 0, true);
}
findInput.addEventListener('input', () => {
  findInput.classList.remove('none');
  if (!findInput.value) { $('find-count').textContent = ''; invoke('find:stop'); return; }
  invoke('find:start', findInput.value, true, false);
});
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); }
  if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
});
$('find-next').onclick = () => findStep(1);
$('find-prev').onclick = () => findStep(-1);
$('find-close').onclick = () => closeFind();
window.mb.on('ui:find', openFind);
window.mb.on('ui:find-next', (dir) => findStep(dir));
window.mb.on('find:result', (r) => {
  $('find-count').textContent = r.matches ? `${r.active} of ${r.matches}` : 'No matches';
  findInput.classList.toggle('none', !r.matches && Boolean(findInput.value));
});

/* ------------------------------------------------------------------ *
 * sidebar open/close + resize
 * ------------------------------------------------------------------ */
function applySidebar() {
  document.body.classList.toggle('no-sidebar', !ui.sidebar.open);
  document.documentElement.style.setProperty('--sidebar-w', ui.sidebar.width + 'px');
  $('mate-toggle').classList.toggle('on', ui.sidebar.open);
  reportLayout();
}
function saveSidebar() { invoke('config:sidebar', ui.sidebar); }
function setSidebarOpen(open) {
  ui.sidebar.open = open;
  applySidebar();
  saveSidebar();
  if (open) window.dispatchEvent(new Event('sidebar-opened'));
}
$('mate-toggle').onclick = () => setSidebarOpen(!ui.sidebar.open);
window.mb.on('ui:toggle-sidebar', () => setSidebarOpen(!ui.sidebar.open));

(function resizer() {
  const handle = $('resizer');
  let startX = 0, startW = 0;
  const move = (e) => {
    const w = Math.max(280, Math.min(900, startW + (startX - e.clientX)));
    ui.sidebar.width = w;
    document.documentElement.style.setProperty('--sidebar-w', w + 'px');
  };
  const up = () => {
    handle.classList.remove('dragging');
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    saveSidebar();
  };
  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    startX = e.clientX;
    startW = ui.sidebar.width;
    handle.classList.add('dragging');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
})();

/* ------------------------------------------------------------------ *
 * boot
 * ------------------------------------------------------------------ */
(async function boot() {
  ui = await invoke('ui:init');
  applySidebar();
  snap = await invoke('tab:state');
  renderTabs();
  renderToolbar();
  renderExtActions();
  if (snap.active && snap.active.internal) address.focus();
})();
