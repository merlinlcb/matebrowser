'use strict';
// mate sidebar: chat with SysMate (/api/chat SSE via main), approvals, model picker,
// sudo unlock, reset, "share this page", and a clear not-running state.

(function () {
  const log = $('log');
  const input = $('input');
  let state = null;     // last /api/state
  let up = false;       // SysMate reachable
  let busy = false;
  let autoScroll = true;
  let pendingCtx = null; // page context to send with the next message
  let pollTimer = null;
  const toolNodes = new Map();
  const approvals = new Map();

  const CTX_HEAD = '[Browser context';
  const CTX_END = '\n[end of browser context]\n\n';

  /* ---------------- chat log ---------------- */
  log.addEventListener('scroll', () => {
    autoScroll = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  });
  // links in mate's answers open as browser tabs
  log.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a) return;
    e.preventDefault();
    invoke('tab:open-url', a.href, e.ctrlKey || e.button === 1);
  });
  function scroll() { if (autoScroll) log.scrollTop = log.scrollHeight; }
  function add(el) { log.appendChild(el); scroll(); return el; }

  function ctxTag(ctx) {
    const d = document.createElement('div');
    d.className = 'ctx-tag';
    let host = '';
    try { host = new URL(ctx.url).host; } catch { host = ctx.url || ''; }
    const label = (ctx.title || host || 'page') + (host && ctx.title ? ' — ' + host : '') +
                  (ctx.selection ? ` · ${ctx.selection.length} chars selected` : '');
    d.innerHTML = icon(ctx.kind === 'link' ? 'link' : 'page') + '<span></span>';
    d.querySelector('span').textContent = label;
    d.title = ctx.url || '';
    return d;
  }

  /** Split a stored user message back into its browser context and the typed text. */
  function parseUser(text) {
    const end = text.indexOf(CTX_END);
    if (!text.startsWith(CTX_HEAD) || end < 0) return { text, ctx: null };
    const head = text.slice(0, end);
    const firstLines = head.split('\n');
    const ctx = { kind: firstLines[0].includes('a link') ? 'link' : 'page' };
    const t = head.match(/^Title: (.*)$/m); if (t) ctx.title = t[1];
    const u = head.match(/^URL: (.*)$/m); if (u) ctx.url = u[1];
    const s = head.indexOf('\nSelected text:\n');
    if (s > 0) ctx.selection = head.slice(s + 16);
    return { text: text.slice(end + CTX_END.length), ctx };
  }

  function bubble(role, text) {
    const d = document.createElement('div');
    d.className = 'msg ' + role;
    if (role === 'assistant') d.innerHTML = md(text);
    else if (role === 'user') {
      const p = parseUser(text);
      if (p.ctx) d.appendChild(ctxTag(p.ctx)).style.display = 'flex';
      d.appendChild(document.createTextNode(p.text));
    } else d.textContent = text;
    return add(d);
  }

  function toolBlock(ev) {
    const d = document.createElement('div');
    d.className = 'tool';
    const tags = [];
    if (ev.mutating && ev.low_risk) tags.push('<span class="tag low">' + (ev.category === 'browser' ? 'browser' : 'desktop') + '</span>');
    else if (ev.mutating) tags.push('<span class="tag write">changes system</span>');
    if (ev.privileged) tags.push('<span class="tag root">root</span>');
    d.innerHTML =
      '<div class="head"><span class="name">' + esc(ev.name) + '</span>' + tags.join('') +
      '<span class="spacer"></span><span class="dur" data-dur><span class="spin"></span>running</span></div>' +
      '<div class="body hidden"><div class="cmd">' + esc(ev.command || '') + '</div>' +
      '<pre data-out style="margin-top:8px"></pre></div>';
    d.querySelector('.head').onclick = () => d.querySelector('.body').classList.toggle('hidden');
    toolNodes.set(ev.id, d);
    return add(d);
  }

  function toolDone(ev) {
    const d = toolNodes.get(ev.id);
    if (!d) return;
    const verdict = ev.ok ? 'ok' : 'exit ' + (ev.exit_code === undefined ? 1 : ev.exit_code);
    d.querySelector('[data-dur]').innerHTML =
      '<span class="tag ' + (ev.ok ? 'ok' : 'fail') + '">' + esc(verdict) + '</span> ' + (ev.duration || 0) + 's';
    d.querySelector('[data-out]').textContent = ev.output || '(no output)';
    if (!ev.ok) d.querySelector('.body').classList.remove('hidden');
    scroll();
  }

  function approvalCard(ev) {
    const d = document.createElement('div');
    d.className = 'approval';
    d.innerHTML =
      '<h4>Approval needed: this will change your system</h4>' +
      '<div class="why">' + esc(ev.description || ev.name || '') + '</div>' +
      '<pre>' + esc(ev.command || '') + '</pre>' +
      '<div class="row">' +
        '<input type="text" placeholder="optional note to mate (e.g. not now, explain first)">' +
        '<button class="primary small" data-yes>Approve &amp; run</button>' +
        '<button class="danger small" data-no>Reject</button>' +
      '</div>';
    const note = d.querySelector('input');
    const settle = (approved, label) => {
      d.classList.add('done');
      d.querySelector('.row').innerHTML = '<span class="verdict ' + (approved ? 'yes' : 'no') + '">' + esc(label) + '</span>';
      approvals.delete(ev.id);
    };
    const finish = async (approved) => {
      d.querySelectorAll('button, input').forEach((b) => { b.disabled = true; });
      const r = await invoke('mate:approve', ev.id, approved, note.value);
      if (!r.ok) {
        settle(false, 'could not send: ' + r.error);
        return;
      }
      settle(approved, approved ? 'approved' : 'rejected');
    };
    d.querySelector('[data-yes]').onclick = () => finish(true);
    d.querySelector('[data-no]').onclick = () => finish(false);
    note.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); });
    if (ev.privileged && !(state && state.sudo_unlocked)) {
      const w = document.createElement('div');
      w.className = 'why';
      w.style.color = 'var(--warn)';
      w.textContent = 'sudo is locked. Unlock it (top of this panel) first, or this will fail.';
      d.insertBefore(w, d.querySelector('.row'));
    }
    approvals.set(ev.id, settle);
    return add(d);
  }

  /* ---------------- streaming a turn ---------------- */
  function setStatus(html) { $('status').innerHTML = html; }
  function setBusy(v) {
    busy = v;
    $('send').disabled = v || !up;
    $('stop').classList.toggle('hidden', !v);
    $('mate-dot').className = 'dot' + (!up ? ' off' : v ? ' busy' : '');
    if (!v) setStatus('');
  }

  function withContext(text, ctx) {
    const head = ctx.kind === 'link'
      ? '[Browser context: a link on the page I am viewing in Mate Browser]'
      : '[Browser context: the page I am viewing in Mate Browser]';
    const lines = [head, 'Title: ' + (ctx.title || ''), 'URL: ' + (ctx.url || '')];
    if (ctx.selection) lines.push('Selected text:', ctx.selection);
    return lines.join('\n') + CTX_END + text;
  }

  async function send(text) {
    text = text.trim();
    if (busy || !text) return;
    if (!up) { await refreshState(); if (!up) return; }
    const message = pendingCtx ? withContext(text, pendingCtx) : text;
    clearCtx();
    bubble('user', message);
    input.value = '';
    input.style.height = 'auto';
    autoScroll = true;
    setBusy(true);
    setStatus('<span class="spin"></span>thinking…');
    await invoke('mate:chat', message);
  }

  window.mb.on('mate:frame', (ev) => {
    switch (ev.type) {
      case 'start': break;
      case 'assistant': bubble('assistant', ev.text); break;
      case 'tool_call': toolBlock(ev); break;
      case 'tool_running': setStatus('<span class="spin"></span>running ' + esc(ev.name) + '…'); break;
      case 'tool_result': toolDone(ev); setStatus('<span class="spin"></span>thinking…'); break;
      case 'approval_request': approvalCard(ev); setStatus('waiting for your approval'); break;
      case 'approval_resolved': {
        const settle = approvals.get(ev.id);
        if (settle) settle(ev.approved, ev.approved ? 'approved (elsewhere)' : 'not approved (timed out or rejected elsewhere)');
        break;
      }
      case 'lane': setStatus('<span class="spin"></span>' + esc(ev.model) + ' · ' + esc(ev.why)); break;
      case 'error':
        bubble('error', ev.text);
        if (ev.down) markDown(ev.text);
        break;
      case 'stopped': bubble('note', 'Stopped. Anything already running on the SysMate side was left to finish.'); break;
      case 'done': break;
      case '_end':
        setBusy(false);
        refreshState();
        break;
      default: break;
    }
  });

  /* ---------------- page context ("share this page") ---------------- */
  function showCtx() {
    const host = $('ctx');
    host.innerHTML = '';
    if (!pendingCtx) { host.classList.add('hidden'); return; }
    host.appendChild(ctxTag(pendingCtx));
    const x = document.createElement('button');
    x.className = 'ghost';
    x.title = 'Don’t send the page';
    x.innerHTML = icon('close');
    x.onclick = clearCtx;
    host.appendChild(x);
    host.classList.remove('hidden');
  }
  function clearCtx() { pendingCtx = null; showCtx(); }

  $('share').onclick = async () => {
    const ctx = await invoke('mate:page-context');
    if (!ctx || !ctx.url || ctx.url.startsWith('mate:')) {
      setStatus('Nothing to share: open a web page first.');
      setTimeout(() => { if (!busy) setStatus(''); }, 2500);
      return;
    }
    pendingCtx = { kind: 'page', ...ctx };
    showCtx();
    input.focus();
  };

  window.mb.on('mate:ask', (ctx) => {
    if (!ui.sidebar.open) setSidebarOpen(true);
    if (ctx && ctx.url && !ctx.url.startsWith('mate:')) {
      pendingCtx = { kind: ctx.kind || 'page', url: ctx.url, title: ctx.title, selection: ctx.selection || '' };
      showCtx();
    }
    input.focus();
  });

  window.mb.on('ui:focus-mate', () => {
    if (!ui.sidebar.open) setSidebarOpen(true);
    input.focus();
  });

  /* ---------------- state, model, sudo, reset ---------------- */
  function markDown(detail) {
    up = false;
    $('down').classList.remove('hidden');
    $('down-detail').textContent = (detail || 'SysMate is not reachable').replace(/\.?\s*$/, '. ') +
      'mate needs the SysMate service to chat.';
    $('model').disabled = true;
    $('sudo-btn').disabled = true;
    $('reset').disabled = true;
    setBusy(busy);
    schedulePoll(4000);
  }

  function markUp() {
    const was = up;
    up = true;
    $('down').classList.add('hidden');
    $('start-msg').textContent = '';
    $('model').disabled = false;
    $('sudo-btn').disabled = false;
    $('reset').disabled = false;
    setBusy(busy);
    schedulePoll(30000);
    return !was;
  }

  function schedulePoll(ms) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(refreshState, ms);
  }

  async function refreshState() {
    const r = await invoke('mate:state');
    if (!r.ok) { markDown(r.error); return; }
    state = r.data;
    const cameUp = markUp();

    renderPicker();
    refreshModels();

    const b = $('sudo-btn');
    b.textContent = state.sudo_unlocked ? 'sudo unlocked' : 'sudo locked';
    b.className = 'pill ' + (state.sudo_unlocked ? 'unlocked' : 'locked');
    b.title = state.sudo_unlocked ? 'Click to lock sudo again' : 'Click to unlock privileged actions';

    if (cameUp) loadHistory();
  }

  async function loadHistory() {
    if (busy) return;
    const h = await invoke('mate:history');
    log.innerHTML = '';
    toolNodes.clear();
    if (h.ok && h.data.messages.length) h.data.messages.forEach((m) => bubble(m.role, m.text));
    else greet();
  }

  function greet() {
    const d = document.createElement('div');
    d.className = 'msg assistant';
    d.innerHTML = md(
      '### mate\n' +
      'I can look after this PC, your mail, calendar and reminders, documents, Paperclip and the homelab. ' +
      'Read-only checks run on their own. **Anything that changes something waits for your approval.**\n\n' +
      'Use **Share this page** to send me the page you are looking at (and any selected text).');
    add(d);
  }

  /* model picker: lanes from /api/state, labels + headroom from /api/models/status */
  let mstat = null;

  function pickLabel(v) {
    const gpuName = mstat && !mstat.hardware.gpu ? 'Ollama' : 'GPU';
    if (v === 'auto') {
      if (!mstat) return 'auto';
      return `auto · ${mstat.prefs.gpu_model}`;
    }
    if (v === 'strata') return 'Strata';
    if (v.startsWith('cpu:')) return `${v.slice(4)} · CPU`;
    return `${v} · ${gpuName}`;
  }

  function gb(n) { return (n / 1e9).toFixed(n >= 10e9 ? 0 : 1) + ' GB'; }

  function headroom() {
    if (!mstat) return state && state.models.length ? 'Model lane (auto = SysMate picks GPU/CPU/Strata)' : 'Ollama unreachable';
    const hw = mstat.hardware;
    const lines = ['auto: GPU normally, CPU lane during games, Strata when it is loaded.'];
    if (hw.gpu) lines.push(`GPU memory: ${gb(hw.gpu.vram_total - hw.gpu.vram_used)} free of ${gb(hw.gpu.vram_total)}`);
    lines.push(`RAM: ${gb(hw.ram_available)} free of ${gb(hw.ram_total)}`);
    const loaded = [...mstat.ollama.gpu.loaded.map((m) => m.name + ' (GPU lane)'), ...mstat.ollama.cpu.loaded.map((m) => m.name + ' (CPU lane)')];
    if (mstat.strata.present && mstat.strata.busy) loaded.push('Strata');
    lines.push('Loaded: ' + (loaded.join(', ') || 'nothing'));
    return lines.join('\n');
  }

  function renderPicker() {
    if (!state) return;
    const sel = $('model');
    const opts = state.models.length ? state.models : [state.model];
    if (!opts.includes(state.model)) opts.push(state.model);
    const sig = opts.join('|') + '#' + (mstat ? mstat.prefs.gpu_model + (mstat.hardware.gpu ? 'g' : 'c') : '');
    if (sel.dataset.sig !== sig) {
      sel.innerHTML = opts.map((m) => `<option value="${esc(m)}">${esc(pickLabel(m))}</option>`).join('') +
        '<option value="__manage">Manage models…</option>';
      sel.dataset.sig = sig;
    }
    sel.value = state.model;
    sel.title = headroom();
    const note = $('model-note');
    const ready = mstat ? mstat.ready : null;
    note.classList.toggle('hidden', !ready || ready.ok);
    if (ready && !ready.ok) $('model-note-text').textContent = `mate can't answer yet: ${ready.why}.`;
  }

  async function refreshModels() {
    const r = await invoke('mate:models-status');
    if (r.ok) mstat = r.data;
    else if (r.status === 404) mstat = null;      // an older SysMate without model setup
    renderPicker();
  }

  $('model').addEventListener('mousedown', () => { if (up) refreshModels(); });
  $('model-note-btn').onclick = () => invoke('open:internal', 'welcome');

  $('model').onchange = async (e) => {
    if (e.target.value === '__manage') {
      e.target.value = state.model;
      invoke('open:internal', 'models');
      return;
    }
    const r = await invoke('mate:model', e.target.value);
    if (!r.ok) { bubble('error', 'Could not switch model: ' + r.error); return; }
    state.model = e.target.value;
  };

  $('reset').onclick = async () => {
    if (busy) return;
    const r = await invoke('mate:reset');
    if (!r.ok) { bubble('error', r.error); return; }
    log.innerHTML = '';
    toolNodes.clear();
    greet();
    refreshState();
  };

  $('webui').onclick = () => invoke('tab:open-url', ui.sysmateUrl || 'http://127.0.0.1:8760', false);

  function modal(html) {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    bg.innerHTML = '<div class="modal">' + html + '</div>';
    bg.addEventListener('mousedown', (e) => { if (e.target === bg) bg.remove(); });
    $('modal-host').appendChild(bg);
    return bg;
  }

  $('sudo-btn').onclick = async () => {
    if (state && state.sudo_unlocked) {
      await invoke('mate:sudo-lock');
      return refreshState();
    }
    const bg = modal(
      '<h3>Unlock sudo</h3>' +
      '<p>Privileged actions still need your approval click by click. The password goes straight to ' +
      'SysMate, which keeps it in memory only: never on disk, never sent to the model, and forgotten ' +
      'when you lock it or SysMate restarts.</p>' +
      '<input type="password" id="pw" placeholder="sudo password" autocomplete="off">' +
      '<div class="err" id="pw-err"></div>' +
      '<div class="row"><button class="primary" id="pw-ok">Unlock</button>' +
      '<button class="ghost" id="pw-cancel">Cancel</button></div>');
    const pw = bg.querySelector('#pw');
    pw.focus();
    const go = async () => {
      bg.querySelector('#pw-err').textContent = '';
      bg.querySelector('#pw-ok').disabled = true;
      const r = await invoke('mate:sudo-unlock', pw.value);
      pw.value = '';
      bg.querySelector('#pw-ok').disabled = false;
      if (r.ok) { bg.remove(); refreshState(); return; }
      bg.querySelector('#pw-err').textContent = r.error || 'incorrect password';
      pw.focus();
    };
    bg.querySelector('#pw-ok').onclick = go;
    bg.querySelector('#pw-cancel').onclick = () => bg.remove();
    pw.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') go();
      if (e.key === 'Escape') bg.remove();
    });
  };

  /* ---------------- not-running state ---------------- */
  $('start-sysmate').onclick = async () => {
    const btn = $('start-sysmate');
    btn.disabled = true;
    $('start-msg').textContent = 'Starting sysmate.service…';
    const r = await invoke('mate:start-service');
    if (!r.ok) {
      $('start-msg').textContent = 'Could not start it:\n' + r.error;
      btn.disabled = false;
      return;
    }
    // the service needs a moment to bind its port
    for (let i = 0; i < 20 && !up; i++) {
      await new Promise((res) => setTimeout(res, 750));
      await refreshState();
    }
    btn.disabled = false;
    if (!up) $('start-msg').textContent = 'The service started but is not answering yet. Check: journalctl --user -u sysmate';
  };
  $('retry').onclick = refreshState;
  window.mb.on('mate:reconnect', () => { up = false; refreshState(); });

  /* ---------------- composer ---------------- */
  $('send').onclick = () => send(input.value);
  $('stop').onclick = () => invoke('mate:stop');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 200) + 'px';
  });

  refreshState();
})();
