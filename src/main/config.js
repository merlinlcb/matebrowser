'use strict';
// Per-user settings. Everything personal lives in ~/.config/matebrowser/config.json
// (or $XDG_CONFIG_HOME/matebrowser). Nothing user-specific is hard-coded elsewhere.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CONFIG_DIR = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'matebrowser');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

const SEARCH_ENGINES = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  searxng: { name: 'SearXNG (local)', url: 'http://127.0.0.1:8888/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/do/search?q=%s' },
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
};

const DEFAULTS = {
  sysmate: {
    url: 'http://127.0.0.1:8760',
    service: 'sysmate.service',
  },
  search: {
    engine: 'duckduckgo',
    // add or override engines here: { "myengine": { "name": "...", "url": "https://.../?q=%s" } }
    engines: {},
  },
  homepage: 'mate://newtab',
  restoreSession: true,
  adblock: { enabled: true },
  sidebar: { open: true, width: 400 },
  // first-run model wizard (mate://welcome) finished once; it doesn't open again after that
  setup: { modelDone: false },
  downloads: { dir: '' }, // empty = the system Downloads folder
  // Agent browsing (Spaces). A domain entry matches the host and its subdomains;
  // '*' is a wildcard inside a host ("*bank*"). Any agent action on a denied domain,
  // reading included, needs an approval card. allowDomains empty = any site; when set,
  // the agent needs approval to go anywhere else.
  agent: {
    denyDomains: [
      '*bank*', 'paypal.com', 'venmo.com', 'wise.com', 'stripe.com', 'coinbase.com', 'kraken.com',
      'mail.google.com', 'myaccount.google.com', 'outlook.live.com', 'outlook.office.com',
      'outlook.office365.com', 'account.microsoft.com', 'mail.proton.me', 'mail.yahoo.com',
      'purelymail.com',
    ],
    allowDomains: [],
    maxSpaces: 4,
    snapshotChars: 6000,
    idleCloseMinutes: 30,
  },
};

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

let current = null;

function load() {
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('config: unreadable, using defaults:', err.message);
  }
  current = merge(DEFAULTS, user);
  if (!fs.existsSync(CONFIG_FILE)) save();
  return current;
}

function get() { return current || load(); }

function save() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(current, null, 2) + '\n');
  fs.renameSync(tmp, CONFIG_FILE);
}

/** Deep-merge a patch into the config and persist it. */
function update(patch) {
  current = merge(get(), patch);
  save();
  return current;
}

function engines() {
  return { ...SEARCH_ENGINES, ...(get().search.engines || {}) };
}

function searchUrl(query) {
  const all = engines();
  const eng = all[get().search.engine] || all.duckduckgo;
  return eng.url.replace('%s', encodeURIComponent(query));
}

module.exports = { CONFIG_DIR, CONFIG_FILE, load, get, update, engines, searchUrl };
