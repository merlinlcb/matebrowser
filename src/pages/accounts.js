'use strict';
// mate://accounts -- mail accounts, Outlook sign-in, calendar and Paperclip, via SysMate's
// /api/setup/* (same functions as the mate-setup CLI). Secrets typed here are sent once,
// then the field is cleared; SysMate never sends them back.

const $ = (id) => document.getElementById(id);
const LABEL = { purelymail: 'Purelymail', gmail: 'Gmail', outlook: 'Outlook.com / Hotmail', other: 'Other (IMAP/SMTP)' };
let status = null;
const results = {};      // account name -> {ok, detail} from the last test
const polls = {};        // account name -> timer while an Outlook sign-in runs
let nameEdited = false;

async function call(action, payload) {
  const r = await api.invoke('pages:setup', action, payload);
  if (!r.ok && r.down) showDown(r.error);
  return r;
}

function showDown(err) {
  $('down').hidden = false;
  $('down').innerHTML = `${esc(err)}. Start it from the mate sidebar, or check the address in <a href="mate://settings/">Settings</a>.`;
}

function msg(el, text, kind = '') {
  el.className = 'msg ' + kind;
  el.textContent = text;
}

// ------------------------------------------------------------------ load + render

async function load() {
  const r = await call('status');
  if (!r.ok) {
    if (!r.down) showDown(r.error);
    $('accounts').innerHTML = `<div class="empty">${esc(r.error)}</div>`;
    return;
  }
  $('down').hidden = true;
  status = r.data;
  renderProviders();
  renderAccounts();
  renderCalendar();
  renderPaperclip();
}

function renderProviders() {
  const sel = $('provider');
  if (!sel.options.length) {
    sel.innerHTML = status.providers.map((p) => `<option value="${esc(p.id)}">${esc(LABEL[p.id] || p.id)}</option>`).join('');
    sel.onchange = providerChanged;
    providerChanged();
  }
}

function providerChanged() {
  const p = $('provider').value;
  $('add').className = p;
  $('provider-help').textContent = (status.providers.find((x) => x.id === p) || {}).help || '';
  if (p === 'outlook' && !$('client-id').value && status.outlook_client_id) $('client-id').value = status.outlook_client_id;
  suggestName();
}

function suggestName() {
  if (nameEdited) return;
  const user = $('user').value.trim();
  const p = $('provider').value;
  $('name').value = user.includes('@')
    ? user.split('@')[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 20) + '-' + p.slice(0, 5)
    : '';
}

function renderAccounts() {
  const box = $('accounts');
  if (!status.accounts.length) {
    box.innerHTML = '<div class="empty">No mail accounts yet. Add one below.</div>';
    $('add-box').open = true;
    return;
  }
  box.innerHTML = '';
  for (const a of status.accounts) {
    const row = document.createElement('div');
    row.className = 'item acct';
    row.dataset.name = a.name;
    const cred = a.has_credentials
      ? `<span class="badge ok">${a.provider === 'outlook' ? 'signed in' : 'password saved'}</span>`
      : `<span class="badge warn">${a.provider === 'outlook' ? 'needs Microsoft sign-in' : 'no password'}</span>`;
    row.innerHTML = `
      <div class="tile-letter" style="background:hsl(${hue(a.name)} 55% 66%)">${esc(a.name[0])}</div>
      <div class="main"><div class="t">${esc(a.name)} <span class="meta">· ${esc(LABEL[a.provider] || a.provider)}</span></div>
        <div class="u">${esc(a.user)}${a.imap ? ' · ' + esc(a.imap) : ''}</div></div>
      ${cred}
      <div class="acts">
        ${a.provider === 'outlook' ? '<button class="small" data-act="signin">Sign in…</button>' : ''}
        <button class="small" data-act="test">Test</button>
        <button class="small danger" data-act="remove">Remove</button>
      </div>`;
    const res = results[a.name];
    if (res) row.append(resultLine(res));
    const login = a.login && ['waiting', 'testing', 'starting'].includes(a.login.state) ? a.login : null;
    if (login) { row.append(signinBox(a.name, login)); if (!polls[a.name]) poll(a.name); }
    row.querySelectorAll('button[data-act]').forEach((btn) => { btn.onclick = () => rowAction(a, btn); });
    box.append(row);
  }
}

function hue(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; }

function resultLine(res) {
  const d = document.createElement('div');
  d.className = 'result ' + (res.busy ? 'msg busy' : res.ok ? 'ok-text' : 'err-text');
  d.textContent = res.busy ? res.detail : (res.ok ? '✓ ' : '✗ ') + (res.detail || (res.ok ? 'works' : 'failed'));
  return d;
}

async function rowAction(a, btn) {
  const act = btn.dataset.act;
  if (act === 'remove') {
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.textContent = 'Really remove?';
      setTimeout(() => { btn.dataset.armed = ''; btn.textContent = 'Remove'; }, 4000);
      return;
    }
    stopPoll(a.name);
    const r = await call('mail-remove', { name: a.name });
    delete results[a.name];
    if (!r.ok) results[a.name] = { ok: false, detail: r.error };
    return load();
  }
  if (act === 'test') {
    results[a.name] = { busy: true, detail: 'Logging in…' };
    renderAccounts();
    const r = await call('mail-test', { name: a.name });
    results[a.name] = r.ok ? r.data : { ok: false, detail: r.error };
    return load();
  }
  if (act === 'signin') return startSignin(a.name);
}

// ------------------------------------------------------------------ Outlook device sign-in

async function startSignin(name) {
  delete results[name];
  results[name] = { busy: true, detail: 'Asking Microsoft for a sign-in code…' };
  renderAccounts();
  const r = await call('outlook-start', { name });
  delete results[name];
  if (!r.ok) results[name] = { ok: false, detail: r.error };
  else if (r.data.state === 'failed') results[name] = { ok: false, detail: r.data.detail };
  await load();
}

function signinBox(name, s) {
  const d = document.createElement('div');
  d.className = 'signin';
  if (s.state === 'testing') {
    d.innerHTML = '<span class="msg busy">Signed in. Checking the mailbox…</span>';
    return d;
  }
  d.innerHTML = `
    <div>1. Open <a href="${esc(s.url)}" target="_blank">${esc(s.url.replace(/^https:\/\//, ''))}</a>
      (sign in there with <b>${esc(status.accounts.find((a) => a.name === name)?.user || 'the account')}</b>)</div>
    <div style="margin:8px 0">2. Enter this code: <span class="code">${esc(s.code)}</span>
      <button class="small" data-act="copy">Copy</button></div>
    <div class="row"><span class="msg busy">Waiting for you to finish at Microsoft…</span>
      <button class="small ghost" data-act="cancel">Cancel</button></div>`;
  d.querySelector('[data-act=copy]').onclick = (e) => {
    navigator.clipboard.writeText(s.code).then(() => { e.target.textContent = 'Copied'; });
  };
  d.querySelector('[data-act=cancel]').onclick = async () => {
    stopPoll(name);
    await call('outlook-cancel', { name });
    results[name] = { ok: false, detail: 'sign-in cancelled' };
    load();
  };
  return d;
}

function poll(name) {
  polls[name] = setInterval(async () => {
    const r = await call('outlook-status', { name });
    if (!r.ok) { stopPoll(name); return load(); }
    const s = r.data;
    if (s.state === 'ok' || s.state === 'failed') {
      stopPoll(name);
      results[name] = { ok: s.state === 'ok', detail: s.detail || (s.state === 'ok' ? 'signed in' : 'sign-in failed') };
      load();
    } else if (s.state === 'testing') {
      const box = document.querySelector(`.acct[data-name="${CSS.escape(name)}"] .signin`);
      if (box && !box.textContent.includes('Checking')) box.replaceWith(signinBox(name, s));
    }
  }, 2000);
}

function stopPoll(name) { clearInterval(polls[name]); delete polls[name]; }

// ------------------------------------------------------------------ add account

$('user').addEventListener('input', suggestName);
$('name').addEventListener('input', () => { nameEdited = $('name').value.trim() !== ''; });

$('add').onsubmit = async (e) => {
  e.preventDefault();
  const provider = $('provider').value;
  const body = { provider, user: $('user').value.trim(), name: $('name').value.trim() };
  if (provider === 'other') { body.imap = $('imap').value.trim(); body.smtp = $('smtp').value.trim(); }
  if (provider === 'outlook') body.client_id = $('client-id').value.trim();
  else body.password = $('password').value;
  $('add-btn').disabled = true;
  msg($('add-msg'), provider === 'outlook' ? 'Saving…' : 'Saving and logging in…', 'busy');
  const r = await call('mail-add', body);
  $('add-btn').disabled = false;
  if (!r.ok) return msg($('add-msg'), r.error, 'err');
  $('password').value = '';
  const name = r.data.account.name;
  msg($('add-msg'), `Saved ${name}.`, 'ok');
  $('add').reset();
  nameEdited = false;
  providerChanged();
  $('add-box').open = false;
  if (r.data.test) results[name] = r.data.test;
  await load();
  if (provider === 'outlook') startSignin(name);
};

// ------------------------------------------------------------------ calendar

function renderCalendar() {
  const c = status.calendar;
  $('cal-help').textContent = c.help;
  if (document.activeElement !== $('cal-url')) $('cal-url').value = (c.url || c.default_url || '').replace(/\/remote\.php\/dav$/, '');
  if (document.activeElement !== $('cal-user')) $('cal-user').value = c.user || '';
  $('cal-status').innerHTML = c.configured
    ? `<span class="badge ok">connected</span> as <b>${esc(c.user)}</b> · reads ${esc(c.calendars.join(', ') || 'nothing')} · new events go into <b>${esc(c.write_calendar)}</b>`
    : '<span class="badge warn">not connected</span>';
  $('cal-btn').textContent = c.configured ? 'Reconnect' : 'Connect';
  $('cal-pass').placeholder = c.configured ? 'enter a new app password to reconnect' : '';
  $('cal-pick-btn').hidden = !c.configured;
}

$('cal').onsubmit = async (e) => {
  e.preventDefault();
  $('cal-btn').disabled = true;
  msg($('cal-msg'), 'Connecting…', 'busy');
  const r = await call('calendar', { url: $('cal-url').value.trim(), user: $('cal-user').value.trim(), password: $('cal-pass').value });
  $('cal-btn').disabled = false;
  if (!r.ok) return msg($('cal-msg'), r.error, 'err');
  $('cal-pass').value = '';
  showCalendars(r.data);
  await load();
};

$('cal-pick-btn').onclick = async () => {
  msg($('cal-msg'), 'Asking Nextcloud…', 'busy');
  const r = await call('calendar-list');
  if (!r.ok) return msg($('cal-msg'), r.error, 'err');
  showCalendars(r.data);
};

function showCalendars(d) {
  if (!d.ok) {
    $('cal-pick').hidden = true;
    const why = /\b401\b/.test(d.detail) ? 'it refused the username or app password (401)'
      : /\b404\b/.test(d.detail) ? 'no calendars at that address for that user (404)'
      : /ConnectError|Name or service|resolve/i.test(d.detail) ? "it couldn't be reached at that address"
      : (d.detail || 'login failed');
    return msg($('cal-msg'), `Saved, but Nextcloud didn't accept it: ${why}. Check the address, username and app password.`, 'err');
  }
  msg($('cal-msg'), `Nextcloud answered: ${d.calendars.length} calendar(s).`, 'ok');
  const s = d.status;
  $('cal-rows').innerHTML = d.calendars.map((c) => `
    <tr><td>${esc(c.label)} <span class="meta">${c.label !== c.slug ? esc(c.slug) : ''}</span></td>
      <td><input type="checkbox" name="read" value="${esc(c.slug)}" ${s.calendars.includes(c.slug) ? 'checked' : ''}></td>
      <td><input type="radio" name="write" value="${esc(c.slug)}" ${s.write_calendar === c.slug ? 'checked' : ''}></td></tr>`).join('');
  if (!document.querySelector('input[name=write]:checked')) {
    const first = document.querySelector('input[name=write][value=personal]') || document.querySelector('input[name=write]');
    if (first) first.checked = true;
  }
  msg($('cal-pick-msg'), '');
  $('cal-pick').hidden = false;
}

$('cal-save').onclick = async () => {
  const read = [...document.querySelectorAll('input[name=read]:checked')].map((x) => x.value);
  const write = document.querySelector('input[name=write]:checked')?.value || '';
  if (!write) return msg($('cal-pick-msg'), 'Pick where new events go.', 'err');
  const r = await call('calendar-choose', { read, write });
  if (!r.ok) return msg($('cal-pick-msg'), r.error, 'err');
  msg($('cal-pick-msg'), 'Saved.', 'ok');
  load();
};

// ------------------------------------------------------------------ Paperclip

function renderPaperclip() {
  const p = status.paperclip;
  $('pc-help').textContent = p.help;
  $('pc-status').innerHTML = p.configured ? '<span class="badge ok">connected</span>' : '<span class="badge warn">not connected</span>';
  $('pc-key').placeholder = p.configured ? 'enter a new key to replace the saved one' : '';
  $('pc-remove').hidden = !p.configured;
}

$('pc').onsubmit = async (e) => {
  e.preventDefault();
  $('pc-btn').disabled = true;
  msg($('pc-msg'), 'Saving and testing…', 'busy');
  const r = await call('paperclip', { key: $('pc-key').value });
  $('pc-btn').disabled = false;
  if (!r.ok) return msg($('pc-msg'), r.error, 'err');
  $('pc-key').value = '';
  msg($('pc-msg'), r.data.ok ? 'Saved. Paperclip answered.' : 'Saved, but Paperclip said: ' + r.data.detail.split('\n').pop(), r.data.ok ? 'ok' : 'err');
  load();
};

$('pc-remove').onclick = async () => {
  const btn = $('pc-remove');
  if (btn.dataset.armed !== '1') {
    btn.dataset.armed = '1'; btn.textContent = 'Really disconnect?';
    setTimeout(() => { btn.dataset.armed = ''; btn.textContent = 'Disconnect'; }, 4000);
    return;
  }
  btn.dataset.armed = ''; btn.textContent = 'Disconnect';
  await call('paperclip-remove', {});
  msg($('pc-msg'), 'Disconnected.', '');
  load();
};

// ------------------------------------------------------------------ test everything

$('test-all').onclick = async () => {
  const box = $('test-results');
  box.hidden = false;
  box.innerHTML = '<div class="test-row"><span class="msg busy">Testing every account, the calendar and Paperclip…</span></div>';
  $('test-all').disabled = true;
  const r = await call('test', {});
  $('test-all').disabled = false;
  if (!r.ok) { box.innerHTML = `<div class="test-row err-text">${esc(r.error)}</div>`; return; }
  const rows = r.data.results;
  if (!rows.length) { box.innerHTML = '<div class="test-row">Nothing is set up yet.</div>'; return; }
  const good = rows.filter((x) => x.ok).length;
  box.innerHTML = `<div class="test-row"><b class="${good === rows.length ? 'ok-text' : 'err-text'}">${good} of ${rows.length} working</b></div>` +
    rows.map((x) => `<div class="test-row" data-kind="${esc(x.kind)}" data-name="${esc(x.name)}" data-ok="${x.ok}">
      <span class="${x.ok ? 'ok-text' : 'err-text'}">${x.ok ? '✓' : '✗'}</span>
      <span class="what">${esc(x.kind === 'mail' ? x.name : x.kind === 'calendar' ? 'Calendar' : 'Paperclip')}</span>
      <span class="detail">${esc(x.detail || '')}</span></div>`).join('');
  for (const x of rows) if (x.kind === 'mail') results[x.name] = { ok: x.ok, detail: x.detail };
  renderAccounts();
};

load();
