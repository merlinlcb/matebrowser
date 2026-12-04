'use strict';
// Small JSON-file stores in the app data dir: history, bookmarks, downloads, session.
// Writes are debounced and atomic (write tmp + rename).

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class JsonStore {
  constructor(file, fallback, delay = 1500) {
    this.file = file;
    this.delay = delay;
    this.timer = null;
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') console.error(`store: ${file} unreadable, starting empty:`, err.message);
      this.data = fallback;
    }
  }

  changed() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.delay);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}

const HISTORY_CAP = 20000;

class History extends JsonStore {
  constructor(dir) { super(path.join(dir, 'history.json'), { entries: {} }); }

  visit(url, title) {
    if (!/^https?:/.test(url)) return;
    const now = Date.now();
    const e = this.data.entries[url] || { url, title: '', visits: 0, first: now };
    e.visits += 1;
    e.last = now;
    if (title) e.title = title;
    this.data.entries[url] = e;
    this.trim();
    this.changed();
  }

  title(url, title) {
    const e = this.data.entries[url];
    if (e && title && e.title !== title) { e.title = title; this.changed(); }
  }

  trim() {
    const keys = Object.keys(this.data.entries);
    if (keys.length <= HISTORY_CAP * 1.05) return;
    keys.sort((a, b) => this.data.entries[b].last - this.data.entries[a].last);
    for (const k of keys.slice(HISTORY_CAP)) delete this.data.entries[k];
  }

  list(query = '', limit = 300) {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    let all = Object.values(this.data.entries);
    if (terms.length) {
      all = all.filter((e) => {
        const hay = (e.url + ' ' + e.title).toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    }
    return all.sort((a, b) => b.last - a.last).slice(0, limit);
  }

  /** Frecency-ranked matches for the address bar. */
  suggest(query, limit = 6) {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const now = Date.now();
    const scored = [];
    for (const e of Object.values(this.data.entries)) {
      const url = e.url.toLowerCase();
      const hay = url + ' ' + (e.title || '').toLowerCase();
      if (!terms.every((t) => hay.includes(t))) continue;
      const ageDays = (now - e.last) / 864e5;
      let score = Math.log2(1 + e.visits) * 10 / (1 + ageDays / 14);
      const bare = stripUrl(url);
      if (bare.startsWith(terms[0])) score += 25;
      if (bare.split('/')[0].startsWith(terms[0])) score += 10;
      score -= bare.length / 40; // prefer shorter (more "root") URLs
      scored.push({ e, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.e);
  }

  remove(url) { delete this.data.entries[url]; this.changed(); }
  clear() { this.data.entries = {}; this.changed(); }
}

function stripUrl(u) { return u.replace(/^[a-z]+:\/\//i, '').replace(/^www\./i, ''); }

class Bookmarks extends JsonStore {
  constructor(dir) { super(path.join(dir, 'bookmarks.json'), { items: [] }, 200); }
  list() { return this.data.items; }
  find(url) { return this.data.items.find((b) => b.url === url); }
  add(url, title) {
    const have = this.find(url);
    if (have) return have;
    const b = { id: crypto.randomUUID(), url, title: title || url, added: Date.now() };
    this.data.items.unshift(b);
    this.changed();
    return b;
  }
  update(id, fields) {
    const b = this.data.items.find((x) => x.id === id);
    if (!b) return null;
    if (typeof fields.title === 'string') b.title = fields.title.slice(0, 500);
    if (typeof fields.url === 'string' && /^(https?|file|mate):/.test(fields.url)) b.url = fields.url;
    this.changed();
    return b;
  }
  remove(id) {
    this.data.items = this.data.items.filter((b) => b.id !== id);
    this.changed();
  }
  removeUrl(url) {
    this.data.items = this.data.items.filter((b) => b.url !== url);
    this.changed();
  }
}

class Downloads extends JsonStore {
  constructor(dir) {
    super(path.join(dir, 'downloads.json'), { items: [] }, 1000);
    // anything that was mid-flight when the app closed is gone now
    for (const d of this.data.items) if (d.state === 'progressing') d.state = 'interrupted';
  }
  list() { return this.data.items; }
  get(id) { return this.data.items.find((d) => d.id === id); }
  add(item) { this.data.items.unshift(item); this.data.items = this.data.items.slice(0, 500); this.changed(); }
  clear() { this.data.items = this.data.items.filter((d) => d.state === 'progressing'); this.changed(); }
}

class Session extends JsonStore {
  constructor(dir) { super(path.join(dir, 'session.json'), { tabs: [], active: 0, bounds: null }, 1000); }
}

module.exports = { History, Bookmarks, Downloads, Session, stripUrl };
