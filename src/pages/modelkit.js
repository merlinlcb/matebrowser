'use strict';
// Shared by mate://welcome and mate://models: SysMate model calls, sizes, pull progress,
// self-test results. Talks to SysMate's /api/models/* and /api/serve/* through main.

const MK = {
  call(action, payload) { return api.invoke('pages:models', action, payload); },

  gb(n) {
    if (!n && n !== 0) return '?';
    const g = n / 1e9;
    return (g >= 10 ? g.toFixed(0) : g.toFixed(1)) + ' GB';
  },

  /** "AMD Radeon RX 9070 · 17 GB VRAM" or "No GPU found". */
  gpuLine(hw) {
    return hw.gpu ? `${hw.gpu.name} · ${MK.gb(hw.gpu.vram_total)} VRAM` : 'No GPU with its own memory found (models run on the CPU)';
  },

  /** Lane that pulls/tests go to: the main Ollama if it's up, else the CPU lane. */
  pullLane(st) {
    if (st.ollama.gpu.up) return 'gpu';
    if (st.ollama.cpu.up) return 'cpu';
    return '';
  },

  laneName(lane, st) {
    if (lane === 'cpu') return 'CPU lane';
    return st && st.hardware.gpu ? 'GPU lane' : 'Ollama';
  },

  /**
   * Start pulling `model` and render progress into `box` until it ends.
   * Resolves with the final job state ({ok, error, ...}).
   */
  async pull(model, lane, box) {
    box.hidden = false;
    box.innerHTML = `<div class="pull">
      <div class="row"><b>${esc(model)}</b><span class="msg busy pull-status">starting…</span>
        <span style="flex:1"></span><button class="small pull-cancel">Cancel</button></div>
      <div class="bar big"><div style="width:0%"></div></div>
      <div class="pull-nums msg"></div></div>`;
    const bar = box.querySelector('.bar > div');
    const status = box.querySelector('.pull-status');
    const nums = box.querySelector('.pull-nums');
    box.querySelector('.pull-cancel').onclick = () => MK.call('pull-cancel');
    let r = await MK.call('pull', { model, lane });
    if (!r.ok) {
      box.innerHTML = `<div class="msg err">${esc(r.error)}</div>`;
      return { ok: false, error: r.error };
    }
    let last = { t: Date.now(), done: 0 };
    let speed = 0;
    for (;;) {
      const j = r.data;
      const pct = j.total ? Math.min(100, (100 * j.completed) / j.total) : 0;
      bar.style.width = pct.toFixed(1) + '%';
      status.textContent = j.status || '…';
      const now = Date.now();
      if (now - last.t > 1500) {
        const s = ((j.completed - last.done) / ((now - last.t) / 1000));
        speed = speed ? speed * 0.6 + s * 0.4 : s;
        last = { t: now, done: j.completed };
      }
      if (j.total) {
        const left = speed > 0 ? Math.round((j.total - j.completed) / speed) : 0;
        nums.textContent = `${MK.gb(j.completed)} of ${MK.gb(j.total)} (${pct.toFixed(0)}%)` +
          (speed > 0 ? ` · ${(speed / 1e6).toFixed(0)} MB/s` + (left > 0 ? ` · about ${MK.dur(left)} left` : '') : '');
      }
      if (j.done) {
        box.querySelector('.pull-cancel').remove();
        status.className = 'msg pull-status ' + (j.ok ? 'ok' : 'err');
        status.textContent = j.ok ? 'downloaded' : (j.error || 'failed');
        if (j.ok) bar.style.width = '100%';
        return j;
      }
      await new Promise((res) => setTimeout(res, 700));
      r = await MK.call('pull-status');
      if (!r.ok) return { ok: false, error: r.error };
    }
  },

  dur(s) {
    if (s < 90) return `${s} s`;
    if (s < 5400) return `${Math.round(s / 60)} min`;
    return `${(s / 3600).toFixed(1)} h`;
  },

  /** Run the tool-call self-test and render it into `box`. Resolves with {ok, data|error}. */
  async test(model, lane, box) {
    box.hidden = false;
    box.innerHTML = `<div class="msg busy">Testing ${esc(model)}: loading it and asking two real mate questions…
      (the first load can take a minute)</div>`;
    const r = await MK.call('test', { model, lane });
    if (!r.ok) {
      box.innerHTML = `<div class="msg err">${esc(r.error)}</div>`;
      return r;
    }
    const d = r.data;
    box.innerHTML = `<div class="msg ${d.ok ? 'ok' : 'err'}"><b>${d.passed}/${d.total} right</b> in ${d.secs} s
        ${d.ok ? '· it calls mate\'s tools correctly' : '· this model may not work well with mate'}</div>
      <table class="tests">${d.results.map((t) => `<tr>
        <td>${t.ok ? '<span class="ok-text">✓</span>' : '<span class="err-text">✗</span>'}</td>
        <td>${esc(t.prompt)}</td>
        <td class="dim">${t.error ? esc(t.error) : t.tool ? 'called <code>' + esc(t.tool) + '</code>' : 'answered in prose: ' + esc(t.answer || '(nothing)')}</td>
        <td class="dim">${t.secs} s</td></tr>`).join('')}</table>`;
    return r;
  },
};
