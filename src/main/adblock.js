'use strict';
// Ad + tracker blocking with Ghostery's engine. The prebuilt lists are cached in the
// app data dir and refreshed when older than LIST_MAX_AGE.

const fs = require('node:fs');
const path = require('node:path');
const { ElectronBlocker } = require('@ghostery/adblocker-electron');

const LIST_MAX_AGE = 3 * 864e5;

let blocker = null;
let enabledOn = null;
let blockedCount = 0;

async function init(ses, dataDir) {
  const cache = path.join(dataDir, 'adblock-engine.bin');
  try {
    const st = fs.statSync(cache);
    if (Date.now() - st.mtimeMs > LIST_MAX_AGE) fs.unlinkSync(cache);
  } catch { /* no cache yet */ }
  blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, {
    path: cache,
    read: fs.promises.readFile,
    write: fs.promises.writeFile,
  });
  blocker.on('request-blocked', () => { blockedCount += 1; });
  return blocker;
}

async function enable(ses, dataDir) {
  if (!blocker) await init(ses, dataDir);
  if (enabledOn) return;
  blocker.enableBlockingInSession(ses);
  enabledOn = ses;
}

function disable() {
  if (!blocker || !enabledOn) return;
  blocker.disableBlockingInSession(enabledOn);
  enabledOn = null;
}

module.exports = {
  init,
  enable,
  disable,
  isEnabled: () => Boolean(enabledOn),
  blocked: () => blockedCount,
};
