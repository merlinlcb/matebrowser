'use strict';
// Phase 3 GUI test: drive mate://accounts against a throwaway SysMate (bin/matebrowser-accounts-test
// starts one with its own HOME on :8770) and a fake CalDAV server. REAL=1 also adds one of the
// user's real Purelymail/Gmail accounts and the real calendar through the page (into the throwaway
// HOME only; values are read from ~/.config/sysmate and never printed).
const { app } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const OUT = process.env.SMOKE_OUT || path.join(os.homedir(), '.cache', 'matebrowser-dev');
const SETUP_HOME = process.env.SETUP_HOME;
const SYSMATE = process.env.SYSMATE_TEST_URL || 'http://127.0.0.1:8770';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-acct-'));
process.env.XDG_CONFIG_HOME = tmp;
process.env.MATEBROWSER_SOCK = path.join(tmp, 'mb.sock');
fs.mkdirSync(path.join(tmp, 'matebrowser'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'matebrowser', 'config.json'), JSON.stringify({ sysmate: { url: SYSMATE }, restoreSession: false, adblock: { enabled: false } }));
app.setPath('userData', path.join(tmp, 'matebrowser'));
fs.mkdirSync(OUT, { recursive: true });

const b = require('../src/main/main.js');
const config = require('../src/main/config');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') { results.push(Boolean(ok)); console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); }
async function until(fn, ms = 20000, step = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(step); }
  return null;
}
const SECRETS = ['gui-test-pw-123', 'cal-app-pw'];
const conf = (...p) => path.join(SETUP_HOME, '.config/sysmate', ...p);
const modeOf = (p) => (fs.statSync(p).mode & 0o777).toString(8);

// ---------------------------------------------------------------- fake CalDAV
const CAL_USER = 'alice';
const dav = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    if (req.headers.authorization !== 'Basic ' + Buffer.from(CAL_USER + ':cal-app-pw').toString('base64')) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }); return res.end();
    }
    const base = `/remote.php/dav/calendars/${CAL_USER}/`;
    const one = (slug, name) => `<d:response><d:href>${base}${slug}/</d:href><d:propstat><d:prop><d:displayname>${name}</d:displayname>` +
      '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype></d:prop></d:propstat></d:response>';
    res.writeHead(207, { 'Content-Type': 'application/xml' });
    res.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">' +
      (req.method === 'PROPFIND' ? one('personal', 'Personal') + one('family', 'Family') + one('work', 'Work') : '') + '</d:multistatus>');
  });
});

app.whenReady().then(async () => {
  try {
    await new Promise((r) => dav.listen(0, '127.0.0.1', r));
    const DAV = `http://127.0.0.1:${dav.address().port}`;
    await until(() => b.win && b.tabs && b.tabs.active);
    await sleep(1500);

    // settings links to the page
    b.openInternal('settings');
    let t = b.tabs.active;
    await until(() => !t.wc.isLoading() && t.wc.getURL().startsWith('mate://settings'));
    const link = await t.wc.executeJavaScript(`!!document.querySelector('a[href="mate://accounts/"]')`);
    check('settings links to mate://accounts', link);
    const blocked = await t.wc.executeJavaScript(`matePages.invoke('pages:setup', 'status').then(() => 'allowed', (e) => e.message)`);
    check('other mate:// pages cannot call setup', /not allowed/.test(blocked), blocked);

    b.openInternal('accounts');
    t = b.tabs.active;
    await until(() => !t.wc.isLoading() && t.wc.getURL().startsWith('mate://accounts'));
    const js = (code) => t.wc.executeJavaScript(code);
    const shot = async (name) => fs.writeFileSync(path.join(OUT, `p3-${name}.png`), (await t.wc.capturePage()).toPNG());
    const text = (id) => js(`document.getElementById(${JSON.stringify(id)}).textContent`);
    const fill = (vals) => js(`(() => { const v = ${JSON.stringify(vals)};
      for (const [id, val] of Object.entries(v)) { const el = document.getElementById(id); el.value = val;
        el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); } })()`);
    const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
    const submit = (id) => js(`document.getElementById(${JSON.stringify(id)}).requestSubmit()`);
    const msgDone = (id) => until(() => js(`(() => { const m = document.getElementById(${JSON.stringify(id)});
      return !m.classList.contains('busy') && m.textContent ? m.className + '|' + m.textContent : ''; })()`), 60000);

    await until(() => js(`document.getElementById('provider').options.length === 4`));
    check('page loads, empty state, add form open', /No mail accounts/.test(await text('accounts')) && await js(`document.getElementById('add-box').open`));
    check('calendar + paperclip show not connected', /not connected/.test(await text('cal-status')) && /not connected/.test(await text('pc-status')));
    await shot('01-empty');

    await fill({ provider: 'gmail' });
    check('provider help text', /apppasswords/.test(await text('provider-help')));
    await fill({ provider: 'other', user: 'bob@example.com' });
    check('short name suggested', (await js(`document.getElementById('name').value`)) === 'bob-other');
    check('IMAP/SMTP fields shown for other', await js(`getComputedStyle(document.getElementById('imap').closest('.field')).display !== 'none'`));

    await fill({ imap: 'bad host!', smtp: 'smtp.example.com', password: SECRETS[0] });
    await submit('add');
    let m = await msgDone('add-msg');
    check('server-side validation error shown', /err\|IMAP server/.test(m || ''), m || '');

    await fill({ imap: '127.0.0.1', smtp: '127.0.0.1' });
    await submit('add');
    m = await msgDone('add-msg');
    check('add account → saved', /ok\|Saved bob-other/.test(m || ''), m || '');
    const row = await until(() => js(`document.querySelector('.acct[data-name="bob-other"] .result')?.textContent || ''`));
    check('account row shows failed login test', /✗ ConnectionRefused/.test(row || ''), row || '');
    check('password field cleared', (await js(`document.getElementById('password').value`)) === '');
    check('secret saved mode 600', modeOf(conf('mail/bob-other.secret')) === '600');
    await shot('02-account');

    await click('.acct[data-name="bob-other"] [data-act=test]');
    const busy = await js(`document.querySelector('.acct[data-name="bob-other"] .result').textContent`);
    const after = await until(() => js(`(() => { const r = document.querySelector('.acct[data-name="bob-other"] .result'); return r && /✗/.test(r.textContent) && r.textContent; })()`));
    check('Test button re-tests', /Logging in/.test(busy) && after, after || busy);

    // Outlook: the real Microsoft endpoint refuses a made-up client id; the page must say so
    await fill({ provider: 'outlook', user: 'olly@outlook.com', 'client-id': '00000000-0000-0000-0000-000000000000' });
    check('outlook: password hidden, client id shown', await js(`getComputedStyle(document.getElementById('password').closest('.field')).display === 'none'
      && getComputedStyle(document.getElementById('client-id').closest('.field')).display !== 'none'`));
    await submit('add');
    const ol = await until(() => js(`(() => { const r = document.querySelector('.acct[data-name="olly-outlo"]');
      if (!r) return ''; const s = r.querySelector('.signin .code'); if (s) return 'code:' + s.textContent;
      const res = r.querySelector('.result'); return res && !res.classList.contains('busy') ? res.textContent : ''; })()`), 60000);
    check('outlook: sign-in started from the page (code or Microsoft error shown)', /^code:|AADSTS|refused|not a valid/i.test(ol || ''), ol || '');
    check('outlook: badge says it needs sign-in', /needs Microsoft sign-in/.test(await js(`document.querySelector('.acct[data-name="olly-outlo"]').textContent`)));
    await shot('03-outlook');

    // remove needs two clicks
    await click('.acct[data-name="olly-outlo"] [data-act=remove]');
    await sleep(300);
    check('remove asks first', fs.existsSync(conf('mail/accounts.json')) && JSON.parse(fs.readFileSync(conf('mail/accounts.json'))).accounts.length === 2);
    await click('.acct[data-name="olly-outlo"] [data-act=remove]');
    await until(() => js(`!document.querySelector('.acct[data-name="olly-outlo"]')`));
    check('remove deletes the account', JSON.parse(fs.readFileSync(conf('mail/accounts.json'))).accounts.length === 1);

    // calendar
    await fill({ 'cal-url': DAV, 'cal-user': CAL_USER, 'cal-pass': 'wrong' });
    await submit('cal');
    m = await msgDone('cal-msg');
    check('calendar: wrong password explained', /err\|.*401/.test(m || ''), (m || '').slice(0, 120));
    await fill({ 'cal-pass': SECRETS[1] });
    await submit('cal');
    m = await msgDone('cal-msg');
    check('calendar: connected, 3 calendars listed', /ok\|Nextcloud answered: 3/.test(m || '') && (await js(`document.querySelectorAll('#cal-rows tr').length`)) === 3, m || '');
    await js(`document.querySelector('input[name=read][value=family]').checked = true; document.querySelector('input[name=write][value=family]').checked = true;`);
    await click('#cal-save');
    await until(() => js(`/into\\s*family/.test(document.getElementById('cal-status').textContent)`));
    const cj = JSON.parse(fs.readFileSync(conf('calendar.json')));
    check('calendar: choices saved', cj.write_calendar === 'family' && cj.calendars.join() === 'personal,family' && cj.url === DAV + '/remote.php/dav', JSON.stringify(cj));
    check('calendar: secret mode 600, password field cleared', modeOf(conf('calendar.secret')) === '600' && (await js(`document.getElementById('cal-pass').value`)) === '');
    await shot('04-calendar');

    // REAL=1: one real mail account + the real calendar through the GUI
    let realCount = 0;
    if (process.env.REAL === '1') {
      const real = path.join(os.homedir(), '.config/sysmate');
      const acct = JSON.parse(fs.readFileSync(path.join(real, 'mail/accounts.json'))).accounts.find((a) => a.provider !== 'outlook');
      const pw = fs.readFileSync(path.join(real, `mail/${acct.name}.secret`), 'utf8').trim();
      SECRETS.push(pw);
      await fill({ provider: acct.provider, user: acct.user });
      await fill({ name: 'gui-' + acct.name, password: pw });
      await submit('add');
      m = await msgDone('add-msg');
      const res = await until(() => js(`document.querySelector('.acct[data-name="gui-${acct.name}"] .result')?.textContent || ''`), 90000);
      check(`REAL: ${acct.provider} account added from the page logs in`, /^✓/.test(res || ''), (res || m || '').startsWith('✓') ? '' : (res || m || '').replace(acct.user, '<user>'));
      const rc = JSON.parse(fs.readFileSync(path.join(real, 'calendar.json')));
      const cpw = fs.readFileSync(path.join(real, 'calendar.secret'), 'utf8').trim();
      SECRETS.push(cpw);
      await fill({ 'cal-url': rc.url, 'cal-user': rc.user, 'cal-pass': cpw });
      await submit('cal');
      m = await msgDone('cal-msg');
      check('REAL: Nextcloud calendar connected from the page', /ok\|Nextcloud answered/.test(m || ''), (m || '').slice(0, 160));
      await js(`document.querySelectorAll('input[name=read]').forEach((x) => { x.checked = ${JSON.stringify(rc.calendars)}.includes(x.value); });
        const w = document.querySelector('input[name=write][value=${JSON.stringify(rc.write_calendar)}]'); if (w) w.checked = true;`);
      await click('#cal-save');
      await msgDone('cal-pick-msg');
      realCount = 1;
    }

    // test everything: bob-other fails (nothing listens), calendar works
    await click('#test-all');
    const tr = await until(() => js(`(() => { const r = document.getElementById('test-results'); return /working/.test(r.textContent) && r.textContent; })()`), 120000);
    const want = `${1 + realCount} of ${2 + realCount} working`;
    check('Test everything lists every item', (tr || '').includes(want) && /bob-other/.test(tr) && /Calendar/.test(tr), (tr || '').slice(0, 200).replace(/\s+/g, ' '));
    await shot('05-test-all');

    // a non-loopback SysMate address is refused before anything is sent
    config.update({ sysmate: { url: 'http://10.255.255.1:8760' } });
    const far = await js(`matePages.invoke('pages:setup', 'status')`);
    check('setup refuses a SysMate that is not on this computer', !far.ok && /this computer/.test(far.error), far.error);
    config.update({ sysmate: { url: SYSMATE } });

    // no secret in the page's API responses or in SysMate's log
    const st = JSON.stringify((await js(`matePages.invoke('pages:setup', 'status')`)).data);
    check('status response has no secrets', SECRETS.every((s) => !st.includes(s)));
    const log = fs.readFileSync(path.join(SETUP_HOME, 'sysmate.log'), 'utf8');
    check('SysMate log has no secrets', log.length > 0 && SECRETS.every((s) => !log.includes(s)), `${log.split('\n').length} lines`);
  } catch (err) {
    check('no exception', false, err.stack);
  }
  const passed = results.filter(Boolean).length;
  console.log(`\n${passed}/${results.length} passed; screenshots in ${OUT}/p3-*.png`);
  dav.close();
  app.exit(passed === results.length ? 0 : 1);
});
