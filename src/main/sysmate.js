'use strict';
// Client for the SysMate API (app.py). All HTTP to SysMate happens here in the main
// process, so the sidebar renderer never needs network access or CORS.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const config = require('./config');

function base() { return config.get().sysmate.url.replace(/\/+$/, ''); }

class ApiError extends Error {
  constructor(status, detail) {
    super(detail || `SysMate returned ${status}`);
    this.status = status;
  }
}

async function api(path, { method = 'GET', body, timeout = 15000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const resp = await fetch(base() + path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
    const text = await resp.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (!resp.ok) throw new ApiError(resp.status, (data && data.detail) || text.slice(0, 300));
    return data;
  } finally {
    clearTimeout(t);
  }
}

/** Wrap a call so the renderer always gets {ok, data} or {ok:false, error, status, down}. */
async function safe(fn) {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const down = !(err instanceof ApiError); // network-level failure = not running
    return { ok: false, down, status: err.status || 0, error: down ? 'SysMate is not reachable at ' + base() : err.message };
  }
}

let chatCtl = null;

/**
 * Run one chat turn. Every SSE frame is passed to onFrame(obj). Resolves when the
 * stream ends. Frames: start, lane, assistant, tool_call, tool_running, tool_result,
 * approval_request, approval_resolved, error, done (see sysmate/static/app.js).
 */
async function chat(message, onFrame) {
  if (chatCtl) throw new Error('a turn is already streaming');
  chatCtl = new AbortController();
  try {
    const resp = await fetch(base() + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
      signal: chatCtl.signal,
    });
    if (!resp.ok) {
      const txt = await resp.text();
      let detail = txt;
      try { detail = JSON.parse(txt).detail || txt; } catch { /* plain text */ }
      onFrame({ type: 'error', text: `SysMate returned ${resp.status}: ${detail}` });
      return;
    }
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of resp.body) {
      buf += dec.decode(chunk, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const part of parts) {
        const line = part.split('\n').find((l) => l.startsWith('data: '));
        if (!line) continue;
        try { onFrame(JSON.parse(line.slice(6))); } catch (e) { console.error('sysmate: bad frame', line); }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') onFrame({ type: 'stopped' });
    else onFrame({ type: 'error', text: 'SysMate is not reachable: ' + (err.cause?.code || err.message), down: true });
  } finally {
    chatCtl = null;
  }
}

function stop() { if (chatCtl) chatCtl.abort(); }

/** systemctl --user start <service>; works from the host or from inside a Flatpak. */
function startService() {
  const svc = config.get().sysmate.service;
  let cmd = 'systemctl';
  let args = ['--user', 'start', svc];
  if (fs.existsSync('/.flatpak-info')) { args = [cmd, ...args]; cmd = 'flatpak-spawn'; args.unshift('--host'); }
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 30000 }, (err, stdout, stderr) => {
      resolve(err ? { ok: false, error: (stderr || err.message).trim() } : { ok: true });
    });
  });
}

module.exports = {
  base,
  state: () => safe(() => api('/api/state', { timeout: 20000 })),
  history: () => safe(() => api('/api/history')),
  setModel: (model) => safe(() => api('/api/model', { method: 'POST', body: { model } })),
  reset: () => safe(() => api('/api/reset', { method: 'POST', body: {} })),
  approve: (id, approved, note) => safe(() => api('/api/approve', { method: 'POST', body: { id, approved, note } })),
  sudoUnlock: (password) => safe(() => api('/api/sudo/unlock', { method: 'POST', body: { password }, timeout: 30000 })),
  sudoLock: () => safe(() => api('/api/sudo/lock', { method: 'POST', body: {} })),
  tools: () => safe(() => api('/api/tools')),
  chat,
  stop,
  startService,
};
