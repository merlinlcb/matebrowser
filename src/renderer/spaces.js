'use strict';
// Agent Spaces in the browser UI: a badge per Space in the tab strip (what it is doing),
// and a read-only peek panel at the top of the sidebar that shows its live frames.

(function () {
  const strip = $('spaces');
  const peek = $('peek');
  const img = $('peek-img');
  let list = [];
  let peekId = null;

  function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } }

  function render() {
    strip.innerHTML = '';
    for (const s of list) {
      const chip = document.createElement('div');
      chip.className = `space-chip ${s.status}${s.id === peekId ? ' peeking' : ''}`;
      const act = s.status === 'idle' ? (host(s.url) || 'idle') : (s.activity || s.status);
      chip.title = `${s.name}${s.task ? ' — ' + s.task : ''}\n${s.title || ''}\n${s.url || ''}\n` +
        `${s.status}${s.activity ? ': ' + s.activity : ''}\nClick to watch (read-only). Right-click to close.`;
      chip.innerHTML = `${icon('bot')}<span class="sdot"></span><span class="sname">${esc(s.name)}</span>` +
        `<span class="sact">${esc(act)}</span>`;
      chip.addEventListener('click', () => invoke('spaces:peek', s.id === peekId ? null : s.id));
      chip.addEventListener('contextmenu', (e) => { e.preventDefault(); invoke('spaces:close', s.id); });
      strip.appendChild(chip);
    }
    const s = list.find((x) => x.id === peekId);
    peek.classList.toggle('hidden', !s);
    if (s) {
      $('peek-title').textContent = `${s.name}${s.task ? ' · ' + s.task : ''}`;
      $('peek-foot').textContent = `${s.status === 'working' ? '● ' : ''}${s.activity || s.status} · ${s.url || ''}`;
      if (document.body.classList.contains('no-sidebar') && typeof setSidebarOpen === 'function') setSidebarOpen(true);
    } else {
      img.removeAttribute('src');
    }
  }

  mb.on('spaces:state', (st) => { list = st.list || []; peekId = st.peek || null; render(); });
  mb.on('spaces:frame', (id, dataUrl) => { if (id === peekId) img.src = dataUrl; });

  $('peek-x').addEventListener('click', () => invoke('spaces:peek', null));
  $('peek-tab').addEventListener('click', () => { if (peekId) invoke('spaces:show', peekId); });
  $('peek-close-space').addEventListener('click', () => { if (peekId) invoke('spaces:close', peekId); });

  invoke('spaces:list').then((st) => { list = st.list || []; peekId = st.peek || null; render(); }).catch(() => {});
})();
