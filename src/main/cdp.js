'use strict';
// CDP driver for one webContents (an agent Space). Uses webContents.debugger, so there is
// no remote debugging port. Gives a compact accessibility snapshot with numeric refs
// ("[12] button "Add to cart"") and the actions the agent can run against those refs.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SHOTS_DIR = path.join(os.homedir(), '.cache', 'matebrowser', 'shots');

const INTERACTIVE = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'menuitem',
  'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'option',
  'listbox', 'treeitem', 'textField', 'PopUpButton', 'ToggleButton', 'disclosureTriangle',
]);
const STRUCTURE = new Set([
  'heading', 'navigation', 'main', 'form', 'search', 'dialog', 'alertdialog', 'alert', 'banner',
  'contentinfo', 'complementary', 'region', 'article', 'list', 'table', 'row', 'img', 'image',
  'figure', 'status', 'tablist', 'menu', 'menubar', 'toolbar', 'Iframe',
]);
const TEXTY = new Set(['StaticText', 'text']);
const MAX_TEXT = 300;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function timed(promise, ms, what) {
  let t;
  return Promise.race([promise, new Promise((_r, reject) => {
    t = setTimeout(() => reject(new StepError(`the page did not answer (${what}) within ${ms / 1000}s`)), ms);
  })]).finally(() => clearTimeout(t));
}
const clean = (s, n = 120) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

class StepError extends Error {}

// Runs in the page with `this` = the element: facts the risk classifier needs.
const DESCRIBE = function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return {};
  const tag = el.tagName.toLowerCase();
  const type = String(el.getAttribute('type') || '').toLowerCase();
  const form = el.form || el.closest('form');
  const searchy = (e) => Boolean(e) && /search|query|^q$|^s$|^k$|keyword|find|filter/i.test(
    [e.name, e.id, e.getAttribute && e.getAttribute('aria-label'), e.placeholder, e.getAttribute && e.getAttribute('role'), e.type].join(' '));
  let searchForm = false;
  if (form) {
    const fields = [...form.querySelectorAll('input, textarea, select')]
      .filter((i) => !['hidden', 'submit', 'button', 'image', 'reset', 'checkbox', 'radio'].includes(i.type));
    searchForm = form.getAttribute('role') === 'search' || /search/i.test(form.getAttribute('action') || '') ||
      (fields.length > 0 && fields.length <= 3 && fields.every((i) => searchy(i) || i.tagName === 'SELECT'));
  }
  const editable = el.isContentEditable || tag === 'textarea';
  return {
    tag, type,
    password: type === 'password',
    autocomplete: String(el.getAttribute('autocomplete') || ''),
    inForm: Boolean(form),
    searchForm,
    searchField: searchy(el) || type === 'search' || Boolean(el.closest('[role=search]')),
    editable,
    isSubmit: (tag === 'button' && (type === '' || type === 'submit') && Boolean(form)) ||
              (tag === 'input' && (type === 'submit' || type === 'image')),
    text: String(el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim().slice(0, 80),
  };
};

class Driver {
  constructor(wc) {
    this.wc = wc;
    this.refs = new Map();      // ref -> {backend, role, name}
    this.byBackend = new Map(); // backendDOMNodeId -> ref
    this.nextRef = 1;
    this.dialogs = [];          // JS dialogs dismissed since the last report
    this.attached = false;
    wc.on('did-navigate', () => this.resetRefs());
  }

  resetRefs() { this.refs.clear(); this.byBackend.clear(); }

  async attach() {
    if (this.attached) return;
    if (this.wc.isDestroyed()) throw new StepError('the Space was closed');
    // a window that never loaded a page has no renderer yet: Page.enable would never answer
    if (!this.wc.getURL()) throw new StepError('the Space has no page open yet');
    const d = this.wc.debugger;
    if (!d.isAttached()) d.attach('1.3');
    if (!this.listening) {
      this.listening = true;
      d.on('detach', () => { this.attached = false; });
      d.on('message', (_e, method, p) => {
        if (method === 'Page.javascriptDialogOpening') {
          // Never let a page's alert/confirm/prompt pop up over the user's screen or stall the agent.
          // beforeunload is accepted (the agent navigating away); everything else is dismissed.
          const accept = p.type === 'alert' || p.type === 'beforeunload';
          this.dialogs.push(`${p.type}: "${clean(p.message, 200)}" (${accept ? 'closed' : 'dismissed'})`);
          d.sendCommand('Page.handleJavaScriptDialog', { accept }).catch(() => {});
        }
      });
    }
    const raw = (m, p = {}) => timed(d.sendCommand(m, p), 10000, m);
    await raw('Page.enable');
    await raw('DOM.enable');
    await raw('Accessibility.enable').catch(() => {});
    await raw('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
    this.attached = true;
  }

  async send(method, params = {}, retry = true) {
    if (this.wc.isDestroyed()) throw new StepError('the Space was closed');
    if (!this.attached) await this.attach();
    try {
      return await timed(this.wc.debugger.sendCommand(method, params), 20000, method);
    } catch (err) {
      // a cross-site navigation swaps the renderer under us: re-attach and try once more
      if (retry && /target closed|not attached|detached|No target/i.test(err.message)) {
        await sleep(400);
        this.attached = false;
        return this.send(method, params, false);
      }
      throw err;
    }
  }

  takeDialogs() { const d = this.dialogs; this.dialogs = []; return d; }

  // ------------------------------------------------------------------ snapshot

  refFor(backend, role, name) {
    let ref = this.byBackend.get(backend);
    if (!ref) {
      ref = this.nextRef++;
      this.byBackend.set(backend, ref);
    }
    this.refs.set(ref, { backend, role, name });
    return ref;
  }

  async axNodes() {
    await this.attach();
    const main = (await this.send('Accessibility.getFullAXTree')).nodes;
    const out = [{ nodes: main, frame: null }];
    // same-process iframes have their own trees; cross-process ones throw and are skipped
    try {
      const { frameTree } = await this.send('Page.getFrameTree');
      const frames = [];
      const walk = (ft) => { for (const c of ft.childFrames || []) { frames.push(c.frame); walk(c); } };
      walk(frameTree);
      for (const f of frames.slice(0, 6)) {
        if (!/^https?:/.test(f.url)) continue;
        try { out.push({ nodes: (await this.send('Accessibility.getFullAXTree', { frameId: f.id })).nodes, frame: f.url }); } catch { /* OOPIF */ }
      }
    } catch { /* no frame tree */ }
    return out;
  }

  /** Lines of the compact tree. */
  async snapshotLines() {
    const lines = [];
    for (const { nodes, frame } of await this.axNodes()) {
      if (frame) lines.push(`iframe ${clean(frame, 100)}`);
      this.renderTree(nodes, lines, frame ? 1 : 0);
    }
    return lines;
  }

  renderTree(nodes, lines, baseDepth) {
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const root = nodes.find((n) => !n.parentId) || nodes[0];
    if (!root) return;
    const role = (n) => (n.role && n.role.value) || '';
    const nameOf = (n) => clean(n.name && n.name.value, 150);
    const prop = (n, key) => {
      const p = (n.properties || []).find((x) => x.name === key);
      return p ? p.value.value : undefined;
    };
    const kids = (n) => (n.childIds || []).map((id) => byId.get(id)).filter(Boolean);

    // does a subtree contain anything we print as its own line?
    const memo = new Map();
    const rich = (n) => {
      if (memo.has(n.nodeId)) return memo.get(n.nodeId);
      const r = !n.ignored && (INTERACTIVE.has(role(n)) || STRUCTURE.has(role(n)));
      const v = r || kids(n).some(rich);
      memo.set(n.nodeId, v);
      return v;
    };
    const textOf = (n) => {
      if (TEXTY.has(role(n))) return nameOf(n);
      return kids(n).map(textOf).filter(Boolean).join(' ');
    };

    const walk = (n, depth, parentName) => {
      if (depth > 40) return;
      const r = role(n);
      const pad = ' '.repeat(Math.min(depth + baseDepth, 12));
      if (n.ignored || r === 'none' || r === 'presentation' || r === 'InlineTextBox' || r === 'LineBreak') {
        for (const c of kids(n)) walk(c, depth, parentName);
        return;
      }
      const name = nameOf(n);
      if (INTERACTIVE.has(r) && n.backendDOMNodeId) {
        if (prop(n, 'hidden')) return;
        const ref = this.refFor(n.backendDOMNodeId, r, name);
        let line = `${pad}[${ref}] ${r}${name ? ` "${name}"` : ''}`;
        const value = n.value && n.value.value;
        if (value !== undefined && value !== '' && r !== 'link') line += ` value="${clean(value, 80)}"`;
        for (const k of ['checked', 'selected', 'expanded', 'pressed']) {
          const v = prop(n, k);
          if (v !== undefined && v !== false && v !== 'false') line += ` ${k}${v === true || v === 'true' ? '' : '=' + v}`;
        }
        if (prop(n, 'disabled')) line += ' disabled';
        if (prop(n, 'focused')) line += ' focused';
        if (prop(n, 'required')) line += ' required';
        lines.push(line);
        // options inside a <select> etc. are worth listing; other text under a control is its name
        if (r === 'combobox' || r === 'listbox' || r === 'menu') for (const c of kids(n)) walk(c, depth + 1, name);
        return;
      }
      if (STRUCTURE.has(r)) {
        if (r === 'heading') {
          lines.push(`${pad}h${prop(n, 'level') || ''} "${name || clean(textOf(n), 150)}"`);
          return;
        }
        if (r === 'img' || r === 'image') { if (name) lines.push(`${pad}img "${name}"`); return; }
        if (!rich(n) && !textOf(n)) return;
        lines.push(`${pad}${r}${name ? ` "${name}"` : ''}`);
        for (const c of kids(n)) walk(c, depth + 1, name);
        return;
      }
      if (!rich(n)) {
        const t = clean(textOf(n), MAX_TEXT);
        if (t && t !== parentName) lines.push(`${pad}${t}`);
        return;
      }
      for (const c of kids(n)) walk(c, depth, parentName);
    };
    walk(root, 0, '');
  }

  /**
   * The snapshot text, capped. `find` keeps only matching lines (plus one line of context);
   * `page` pages through a long one.
   */
  async snapshot({ cap = 6000, find = '', page = 1 } = {}) {
    let lines = await this.snapshotLines();
    if (find) {
      const f = find.toLowerCase();
      const keep = new Set();
      lines.forEach((l, i) => { if (l.toLowerCase().includes(f)) { keep.add(i - 1); keep.add(i); keep.add(i + 1); } });
      const hits = lines.filter((_l, i) => keep.has(i));
      lines = hits.length ? hits : [`(nothing on the page matches "${find}")`];
    }
    const pages = [];
    let cur = [];
    let size = 0;
    for (const l of lines) {
      if (size + l.length + 1 > cap && cur.length) { pages.push(cur); cur = []; size = 0; }
      cur.push(l.length > cap ? l.slice(0, cap) : l);
      size += l.length + 1;
    }
    if (cur.length || !pages.length) pages.push(cur);
    const n = Math.max(1, Math.min(page, pages.length));
    let text = pages[n - 1].join('\n');
    if (pages.length > 1) {
      text += `\n… page ${n} of ${pages.length}` +
        (n < pages.length ? ` (more: page=${n + 1}, or narrow it with find="...")` : '');
    }
    return text;
  }

  // ------------------------------------------------------------------ elements

  resolveRef(ref) {
    const r = this.refs.get(Number(ref));
    if (!r) throw new StepError(`ref [${ref}] is not known on this page (it changed, or that number was never shown). Take a new snapshot.`);
    return r;
  }

  async objectId(backend) {
    try {
      const { object } = await this.send('DOM.resolveNode', { backendNodeId: backend });
      return object.objectId;
    } catch {
      throw new StepError('that element is gone from the page. Take a new snapshot.');
    }
  }

  async callOn(backend, fn, args = []) {
    const objectId = await this.objectId(backend);
    const r = await this.send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: fn.toString(),
      arguments: args.map((value) => ({ value })),
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw new StepError(clean(r.exceptionDetails.exception?.description || r.exceptionDetails.text, 300));
    return r.result.value;
  }

  /** Facts about an element for the risk classifier. */
  async describe(ref) {
    const r = this.resolveRef(ref);
    const info = await this.callOn(r.backend, DESCRIBE);
    return { ...info, role: r.role, name: r.name };
  }

  /** describe() for whatever has keyboard focus (key presses without a ref). */
  async describeFocused() {
    const r = await this.send('Runtime.evaluate', { expression: 'document.activeElement' });
    if (!r.result || !r.result.objectId) return null;
    const v = await this.send('Runtime.callFunctionOn', {
      objectId: r.result.objectId, functionDeclaration: DESCRIBE.toString(), returnByValue: true,
    });
    const info = v.result && v.result.value;
    if (!info || info.tag === 'body') return null;
    return { ...info, role: '', name: info.text };
  }

  // ------------------------------------------------------------------ actions

  /** After an action: if it started a navigation, wait for it to finish. */
  async settle(maxMs = 15000) {
    await sleep(350);
    if (!this.wc.isDestroyed() && this.wc.isLoading()) await this.waitLoad(maxMs);
  }

  waitLoad(maxMs = 20000) {
    return new Promise((resolve) => {
      if (this.wc.isDestroyed() || !this.wc.isLoading()) return resolve(true);
      const t = setTimeout(() => { this.wc.off('did-stop-loading', done); resolve(false); }, maxMs);
      const done = () => { clearTimeout(t); setTimeout(() => resolve(true), 250); };
      this.wc.once('did-stop-loading', done);
    });
  }

  async center(backend) {
    await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: backend }).catch(() => {});
    let quads;
    try { ({ quads } = await this.send('DOM.getContentQuads', { backendNodeId: backend })); } catch { quads = []; }
    if (!quads || !quads.length) return null;
    const q = quads[0];
    return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
  }

  async click(ref) {
    const r = this.resolveRef(ref);
    const pt = await this.center(r.backend);
    let note = '';
    let viaJs = !pt;
    if (pt) {
      // is something (a cookie banner, an overlay) on top of the element?
      const cover = await this.callOn(r.backend, function (x, y) {
        if (this.ownerDocument !== document) return '';
        const el = this.nodeType === 1 ? this : this.parentElement;
        const hit = document.elementFromPoint(x, y);
        if (!hit || el === hit || el.contains(hit) || hit.contains(el)) return '';
        return (hit.tagName.toLowerCase() + ' ' + String(hit.innerText || '').replace(/\s+/g, ' ').slice(0, 50)).trim();
      }, [pt.x, pt.y]).catch(() => '');
      if (cover) { viaJs = true; note = ` (covered by ${cover}; clicked it directly)`; }
    } else {
      note = ' (not visible; clicked it directly)';
    }
    if (viaJs) {
      await this.callOn(r.backend, function () { (this.nodeType === 1 ? this : this.parentElement).click(); });
    } else {
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
      await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    }
    await this.settle();
    return `clicked [${ref}] ${r.role} "${r.name}"${note}`;
  }

  async type(ref, text, { clear = true, enter = false } = {}) {
    const r = this.resolveRef(ref);
    await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: r.backend }).catch(() => {});
    try { await this.send('DOM.focus', { backendNodeId: r.backend }); } catch {
      await this.callOn(r.backend, function () { this.focus(); });
    }
    if (clear) {
      await this.callOn(r.backend, function () {
        if (typeof this.select === 'function') { this.select(); return; }
        const range = document.createRange();
        range.selectNodeContents(this);
        const s = window.getSelection(); s.removeAllRanges(); s.addRange(range);
      });
      if (!text) await this.pressKey('Delete');
    }
    if (text) await this.send('Input.insertText', { text: String(text) });
    if (enter) { await this.pressKey('Enter'); await this.settle(); }
    return `typed ${JSON.stringify(clean(text, 60))} into [${ref}] "${r.name}"${enter ? ' and pressed Enter' : ''}`;
  }

  async select(ref, choice) {
    const r = this.resolveRef(ref);
    const res = await this.callOn(r.backend, function (want) {
      if (this.tagName !== 'SELECT') return { error: 'not a <select>; click it, then click the option' };
      const w = String(want).toLowerCase().trim();
      const opts = [...this.options];
      const o = opts.find((x) => x.value.toLowerCase() === w) || opts.find((x) => x.text.trim().toLowerCase() === w) ||
                opts.find((x) => x.text.toLowerCase().includes(w));
      if (!o) return { error: 'no option matches; options are: ' + opts.map((x) => x.text.trim()).slice(0, 30).join(' | ') };
      this.value = o.value;
      this.dispatchEvent(new Event('input', { bubbles: true }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: o.text.trim() };
    }, [choice]);
    if (res.error) throw new StepError(res.error);
    await this.settle();
    return `selected "${res.ok}" in [${ref}] "${r.name}"`;
  }

  async pressKey(key) {
    const K = {
      Enter: { code: 'Enter', vk: 13, text: '\r' }, Tab: { code: 'Tab', vk: 9 }, Escape: { code: 'Escape', vk: 27 },
      Backspace: { code: 'Backspace', vk: 8 }, Delete: { code: 'Delete', vk: 46 }, Space: { code: 'Space', vk: 32, text: ' ', key: ' ' },
      ArrowUp: { code: 'ArrowUp', vk: 38 }, ArrowDown: { code: 'ArrowDown', vk: 40 }, ArrowLeft: { code: 'ArrowLeft', vk: 37 },
      ArrowRight: { code: 'ArrowRight', vk: 39 }, PageUp: { code: 'PageUp', vk: 33 }, PageDown: { code: 'PageDown', vk: 34 },
      Home: { code: 'Home', vk: 36 }, End: { code: 'End', vk: 35 },
    };
    const k = K[key];
    if (!k) throw new StepError(`unknown key ${key}; use one of ${Object.keys(K).join(', ')}`);
    const base = { key: k.key || key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
    await this.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  async key(key, ref) {
    if (ref) {
      const r = this.resolveRef(ref);
      await this.send('DOM.focus', { backendNodeId: r.backend }).catch(() => {});
    }
    await this.pressKey(key);
    await this.settle();
    return `pressed ${key}${ref ? ` in [${ref}]` : ''}`;
  }

  async scroll({ ref, direction = 'down' } = {}) {
    if (ref) {
      const r = this.resolveRef(ref);
      await this.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: r.backend });
      return `scrolled to [${ref}]`;
    }
    if (direction === 'top' || direction === 'bottom') {
      await this.send('Runtime.evaluate', { expression: `window.scrollTo(0, ${direction === 'top' ? 0 : 'document.documentElement.scrollHeight'})` });
    } else {
      const [w, h] = this.size();
      await this.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: w / 2, y: h / 2, deltaX: 0, deltaY: (direction === 'up' ? -1 : 1) * h * 0.8 });
    }
    await sleep(400);
    return `scrolled ${direction}`;
  }

  size() {
    try { const b = this.wc.getOwnerBrowserWindow().getContentBounds(); return [b.width, b.height]; } catch { return [1280, 900]; }
  }

  async waitText(text, timeoutMs = 10000) {
    const end = Date.now() + Math.min(timeoutMs, 30000);
    const want = String(text).toLowerCase();
    while (Date.now() < end) {
      const r = await this.send('Runtime.evaluate', { expression: 'document.body ? document.body.innerText : ""', returnByValue: true }).catch(() => null);
      if (r && String(r.result.value || '').toLowerCase().includes(want)) return `"${clean(text, 60)}" is on the page`;
      await sleep(300);
    }
    throw new StepError(`"${clean(text, 60)}" did not appear within ${Math.round(timeoutMs / 1000)}s`);
  }

  async read(ref, cap = 8000) {
    let text;
    if (ref) {
      const r = this.resolveRef(ref);
      text = await this.callOn(r.backend, function () { return (this.innerText || this.textContent || '').trim(); });
    } else {
      const r = await this.send('Runtime.evaluate', {
        expression: `(() => { const m = document.querySelector('main, [role=main], article') || document.body; return m ? m.innerText : ''; })()`,
        returnByValue: true,
      });
      text = String(r.result.value || '');
    }
    text = text.replace(/\n{3,}/g, '\n\n').trim();
    if (text.length > cap) text = text.slice(0, cap) + `\n… [${text.length - cap} more characters; read a specific ref for the rest]`;
    return text;
  }

  async screenshot(tag) {
    await this.attach();
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    const file = path.join(SHOTS_DIR, `${tag}-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  async evaluate(js) {
    const r = await this.send('Runtime.evaluate', { expression: String(js), returnByValue: true, awaitPromise: true, timeout: 10000 });
    if (r.exceptionDetails) throw new StepError('script error: ' + clean(r.exceptionDetails.exception?.description || r.exceptionDetails.text, 300));
    let v = r.result.value;
    if (v === undefined) v = r.result.description || 'undefined';
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > 4000 ? s.slice(0, 4000) + '…' : s;
  }
}

module.exports = { Driver, StepError };
