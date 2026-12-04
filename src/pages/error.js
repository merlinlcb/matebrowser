'use strict';

const p = new URLSearchParams(location.search);
const url = p.get('u') || '';
const code = p.get('c') || '';
const desc = p.get('d') || '';

const HINTS = {
  'ERR_NAME_NOT_RESOLVED': 'The site’s address couldn’t be found. Check the spelling, or your DNS.',
  'ERR_INTERNET_DISCONNECTED': 'You appear to be offline.',
  'ERR_CONNECTION_REFUSED': 'Nothing is answering at that address. If it is a local service, is it running?',
  'ERR_CONNECTION_TIMED_OUT': 'The site took too long to answer.',
  'ERR_CERT_AUTHORITY_INVALID': 'The site’s certificate isn’t trusted, so the connection was stopped to protect you.',
  'ERR_CERT_COMMON_NAME_INVALID': 'The certificate doesn’t match this address, so the connection was stopped.',
  'ERR_CERT_DATE_INVALID': 'The site’s certificate has expired or isn’t valid yet.',
  'ERR_BLOCKED_BY_CLIENT': 'This was blocked by the ad and tracker blocker.',
};

document.title = code === 'crashed' ? 'Tab crashed' : 'Can’t open this page';
document.getElementById('title').textContent = code === 'crashed' ? 'This tab crashed' : 'This page can’t be reached';
document.getElementById('url').textContent = url;
document.getElementById('desc').textContent = HINTS[desc] || (code === 'crashed' ? desc : '');
document.getElementById('code').textContent = code === 'crashed' ? '' : `${desc} (${code})`;
// the browser reloads the original address (not this page) when asked to reload
document.getElementById('retry').onclick = () => { if (/^(https?|file):/.test(url)) location.href = url; };
