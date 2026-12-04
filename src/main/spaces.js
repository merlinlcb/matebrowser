'use strict';
// Agent Spaces: hidden, offscreen-rendered browser windows in the same session as the
// user's tabs (so the agent is signed in wherever the user is). They are never shown and
// never focusable, so they can't steal the keyboard or the screen. Their painted frames
// can be "peeked" in the sidebar, which makes watching them read-only by construction.

const { BrowserWindow } = require('electron');
const { Driver } = require('./cdp');
const config = require('./config');

const WIDTH = 1280;
const HEIGHT = 900;
const PEEK_WIDTH = 640;

class Spaces {
  /**
   * @param {object} o
   * @param {string} o.partition
   * @param {Function} o.onChange  (list) whenever a Space's state changes
   * @param {Function} o.onFrame   (id, dataUrl) frames for the peeked Space
   */
  constructor(o) {
    Object.assign(this, o);
    this.map = new Map();
    this.nextId = 1;
    this.peekId = null;
    this.pending = false;
    this.idleTimer = setInterval(() => this.closeIdle(), 60_000);
    this.idleTimer.unref?.();
  }

  owns(wc) { return [...this.map.values()].some((s) => s.wc === wc); }

  get(key) {
    if (key === undefined || key === null || key === '') return null;
    const n = Number(key);
    if (Number.isInteger(n) && this.map.has(n)) return this.map.get(n);
    const k = String(key).toLowerCase();
    return [...this.map.values()].find((s) => s.name.toLowerCase() === k) || null;
  }

  /** The Space a call without an explicit one means: the most recently used. */
  latest() {
    let best = null;
    for (const s of this.map.values()) if (!best || s.lastUsed > best.lastUsed) best = s;
    return best;
  }

  create({ name = '', task = '' } = {}) {
    const max = Math.max(1, Number(config.get().agent.maxSpaces) || 4);
    if (this.map.size >= max) {
      // reuse room: close the longest-idle Space that isn't working or being watched
      const idle = [...this.map.values()].filter((s) => s.status !== 'working' && s.id !== this.peekId)
        .sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (!idle) throw new Error(`all ${max} Spaces are busy; close one first`);
      this.close(idle.id);
    }
    const id = this.nextId++;
    const win = new BrowserWindow({
      show: false,
      focusable: false,
      skipTaskbar: true,
      width: WIDTH,
      height: HEIGHT,
      webPreferences: {
        offscreen: true,
        partition: this.partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    const wc = win.webContents;
    wc.setFrameRate(5);
    wc.setAudioMuted(true);
    const space = {
      id,
      name: name || `Space ${id}`,
      task: String(task || '').slice(0, 120),
      status: 'idle',
      activity: '',
      win,
      wc,
      driver: new Driver(wc),
      created: Date.now(),
      lastUsed: Date.now(),
      loadError: '',
      lastFrame: 0,
    };
    this.map.set(id, space);
    this.wire(space);
    this.changed();
    return space;
  }

  wire(space) {
    const { wc } = space;
    const refresh = () => this.changed();
    wc.on('page-title-updated', refresh);
    wc.on('did-navigate', () => { space.loadError = ''; refresh(); });
    wc.on('did-navigate-in-page', refresh);
    wc.on('did-start-loading', refresh);
    wc.on('did-stop-loading', refresh);
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (isMainFrame && code !== -3) space.loadError = `${desc || 'error ' + code} loading ${url}`;
    });
    // links that open a new window stay in this Space
    wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) setImmediate(() => { if (!wc.isDestroyed()) wc.loadURL(url).catch(() => {}); });
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e, url) => { if (!/^(https?:|about:blank)/i.test(url)) e.preventDefault(); });
    wc.on('will-prevent-unload', (e) => e.preventDefault()); // never a "leave page?" dialog
    wc.on('render-process-gone', (_e, d) => { if (d.reason !== 'clean-exit') { space.status = 'error'; space.activity = `page crashed (${d.reason})`; refresh(); } });
    wc.on('paint', (_e, _dirty, image) => {
      if (this.peekId !== space.id) return;
      const now = Date.now();
      if (now - space.lastFrame < 200) return;
      space.lastFrame = now;
      this.onFrame(space.id, 'data:image/jpeg;base64,' + image.resize({ width: PEEK_WIDTH }).toJPEG(72).toString('base64'));
    });
    space.win.on('closed', () => {
      if (this.map.get(space.id) === space) this.map.delete(space.id);
      if (this.peekId === space.id) this.peekId = null;
      this.changed();
    });
  }

  setActivity(space, status, activity = '') {
    space.status = status;
    space.activity = String(activity || '').slice(0, 120);
    space.lastUsed = Date.now();
    this.changed();
  }

  close(id) {
    const s = this.map.get(Number(id));
    if (!s) return false;
    this.map.delete(s.id);
    if (this.peekId === s.id) this.peekId = null;
    if (!s.win.isDestroyed()) s.win.destroy();
    this.changed();
    return true;
  }

  closeAll() { for (const id of [...this.map.keys()]) this.close(id); }

  closeIdle() {
    const mins = Number(config.get().agent.idleCloseMinutes) || 0;
    if (!mins) return;
    const cutoff = Date.now() - mins * 60_000;
    for (const s of [...this.map.values()]) {
      if (s.status !== 'working' && s.id !== this.peekId && s.lastUsed < cutoff) this.close(s.id);
    }
  }

  /** Start/stop streaming a Space's frames to the sidebar. */
  peek(id) {
    const s = id ? this.map.get(Number(id)) : null;
    for (const x of this.map.values()) if (!x.wc.isDestroyed()) x.wc.setFrameRate(x === s ? 12 : 5);
    this.peekId = s ? s.id : null;
    if (s) {
      s.lastFrame = 0;
      s.wc.invalidate(); // force a paint so the panel isn't blank until the page changes
      s.wc.capturePage().then((img) => {
        if (this.peekId === s.id && !img.isEmpty()) this.onFrame(s.id, 'data:image/jpeg;base64,' + img.resize({ width: PEEK_WIDTH }).toJPEG(72).toString('base64'));
      }).catch(() => {});
    }
    this.changed();
    return this.peekId;
  }

  info(s) {
    const url = s.wc.isDestroyed() ? '' : s.wc.getURL();
    return {
      id: s.id,
      name: s.name,
      task: s.task,
      status: s.status,
      activity: s.activity,
      url,
      title: s.wc.isDestroyed() ? '' : s.wc.getTitle(),
      loading: !s.wc.isDestroyed() && s.wc.isLoading(),
      peeking: this.peekId === s.id,
      idleSeconds: Math.round((Date.now() - s.lastUsed) / 1000),
    };
  }

  list() { return [...this.map.values()].map((s) => this.info(s)); }

  changed() {
    if (this.pending) return;
    this.pending = true;
    setImmediate(() => { this.pending = false; this.onChange(this.list(), this.peekId); });
  }
}

module.exports = { Spaces };
