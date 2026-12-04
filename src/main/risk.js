'use strict';
// Risk tiers for agent actions in Spaces. Electron is the enforcement point: a risky
// step only runs with a one-time approval token that SysMate gets after the user clicks
// Approve. Everything here is a heuristic that errs on the side of asking.
//
//   low:   snapshot, read, navigate, scroll, select, type, back/forward, wait, screenshot
//   ask:   submitting a (non-search) form, buying/checkout, sending/posting, deleting,
//          signing up, JS eval, typing into payment-card fields, and ANY action on a
//          deny-listed domain (or outside the allow list when one is set)
//   never: typing into password fields; non-web URLs

const config = require('./config');

// Words on a button/link that mean "this commits something". Kept to strong verbs so
// ordinary navigation ("Comments", "Add to cart") doesn't need a card.
const COMMIT_RE = new RegExp([
  'buy', 'buy now', 'purchase', 'check ?out', 'place (your )?order', 'order now', 'complete order',
  'pay', 'pay now', 'payment', 'donate', 'send', 'send message', 'post', 'publish', 'tweet', 'reply',
  'submit', 'confirm', 'delete', 'delete account', 'transfer', 'book now', 'reserve', 'sign up',
  'register', 'create account', 'subscribe', 'unsubscribe', 'save changes', 'accept offer', 'bid',
].map((w) => w.replace(/ /g, '\\s+')).join('|'), 'i');
const COMMIT_WORDS = new RegExp(`^\\W*(${COMMIT_RE.source})\\b`, 'i');

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

function hostMatches(host, pattern) {
  const p = String(pattern || '').trim().toLowerCase();
  if (!host || !p) return false;
  if (p.includes('*')) {
    const re = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
    return re.test(host);
  }
  return host === p || host.endsWith('.' + p);
}

/** Why the agent may not freely act on this URL, or '' if it may. */
function domainReason(url) {
  const host = hostOf(url);
  if (!host) return '';
  const a = config.get().agent || {};
  const deny = (a.denyDomains || []).find((p) => hostMatches(host, p));
  if (deny) return `${host} is on the deny list (${deny})`;
  const allow = a.allowDomains || [];
  if (allow.length && !allow.some((p) => hostMatches(host, p))) return `${host} is not on the allow list`;
  return '';
}

/** URLs the agent may open at all. */
function urlRefusal(url) {
  if (!/^https?:\/\//i.test(String(url || ''))) return 'only http(s) addresses can be opened in a Space';
  return '';
}

function label(info) {
  return (info && (info.name || info.text) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

/**
 * Classify one step against the live page.
 * @param step   {do, ref, text, enter, url, ...}
 * @param ctx    {url, info}  info = Driver.describe(ref) when the step targets an element
 * @returns {level:'low'|'ask'|'never', reason}
 */
function classifyStep(step, ctx) {
  const kind = step.do;
  if (kind === 'navigate') {
    const no = urlRefusal(step.url);
    if (no) return { level: 'never', reason: no };
    const why = domainReason(step.url);
    return why ? { level: 'ask', reason: `open ${hostOf(step.url)}: ${why}` } : { level: 'low' };
  }
  const info = ctx.info || null;
  if ((kind === 'type' || kind === 'key') && info && info.password) {
    return { level: 'never', reason: 'the model never types into password fields; sign in yourself (open the Space as a tab)' };
  }
  const onDomain = domainReason(ctx.url);
  if (onDomain && !['wait', 'back', 'forward', 'screenshot'].includes(kind)) {
    return { level: 'ask', reason: `${describeStep(step, info)} on ${onDomain}` };
  }
  if (kind === 'eval') return { level: 'ask', reason: 'run JavaScript in the page' };
  if (!info) return { level: 'low' };

  if (kind === 'type') {
    if (/^cc-|card|cvc|cvv/i.test(info.autocomplete || '') || /card number|cvc|cvv|security code/i.test(label(info))) {
      return { level: 'ask', reason: `type into the payment field "${label(info)}"` };
    }
    if (step.enter) return submitRisk(info, `type into "${label(info)}" and press Enter`);
    return { level: 'low' };
  }
  if (kind === 'key') {
    if (/^enter$/i.test(step.key || '')) return submitRisk(info, `press Enter in "${label(info)}"`);
    return { level: 'low' };
  }
  if (kind === 'click') {
    const name = label(info);
    if (COMMIT_WORDS.test(name)) return { level: 'ask', reason: `click "${name}" (${info.role || info.tag}), which looks like it commits something` };
    if (info.isSubmit && !info.searchForm) return { level: 'ask', reason: `click "${name || 'submit'}", which submits a form` };
    return { level: 'low' };
  }
  return { level: 'low' };
}

/** Enter in a field: fine in a search box, a form submit elsewhere, "send" in a message box. */
function submitRisk(info, what) {
  if (info.searchField || info.searchForm) return { level: 'low' };
  if (info.editable) return { level: 'ask', reason: `${what}: in a message box this may send it` };
  if (info.inForm) return { level: 'ask', reason: `${what}: this submits a form` };
  return { level: 'ask', reason: `${what}: this may submit what was typed` };
}

function describeStep(step, info) {
  const what = info ? ` "${label(info)}"` : '';
  switch (step.do) {
    case 'click': return `click${what}`;
    case 'type': return `type into${what}`;
    case 'select': return `choose an option in${what}`;
    case 'key': return `press ${step.key}`;
    case 'read': return 'read the page';
    case 'snapshot': return 'read the page';
    case 'scroll': return 'scroll';
    case 'wait_text': return 'read the page';
    default: return step.do;
  }
}

module.exports = { classifyStep, domainReason, urlRefusal, hostOf, hostMatches, describeStep, label };
