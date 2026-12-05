'use strict';
// Native menus: page context menu, tab-strip menu, and the toolbar "⋮" menu.
// Native menus draw above the WebContentsViews, so they never get hidden.

const { Menu, clipboard } = require('electron');

function truncate(s, n) { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

/** Right-click inside a web page. `b` is the browser controller from main.js. */
function pageMenu(b, tab, p) {
  const wc = tab.wc;
  const items = [];
  const sep = () => { if (items.length && items[items.length - 1].type !== 'separator') items.push({ type: 'separator' }); };

  if (p.misspelledWord) {
    for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    items.push({ label: 'Add to dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
    sep();
  }

  if (p.linkURL) {
    items.push(
      { label: 'Open link in new tab', click: () => b.tabs.create(p.linkURL, { background: true, afterId: tab.id }) },
      { label: 'Copy link address', click: () => clipboard.writeText(p.linkURL) },
      { label: 'Ask mate about this link', click: () => b.askMate({ url: p.linkURL, title: p.linkText || p.linkURL, kind: 'link' }) },
    );
    sep();
  }

  if (p.mediaType === 'image' && p.srcURL) {
    items.push(
      { label: 'Open image in new tab', click: () => b.tabs.create(p.srcURL, { background: true, afterId: tab.id }) },
      { label: 'Save image…', click: () => wc.downloadURL(p.srcURL) },
      { label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) },
      { label: 'Copy image address', click: () => clipboard.writeText(p.srcURL) },
    );
    sep();
  }

  if (p.isEditable) {
    items.push(
      { label: 'Undo', role: 'undo', enabled: p.editFlags.canUndo },
      { label: 'Redo', role: 'redo', enabled: p.editFlags.canRedo },
      { type: 'separator' },
      { label: 'Cut', role: 'cut', enabled: p.editFlags.canCut },
      { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
      { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste },
      { label: 'Select all', role: 'selectAll' },
    );
    sep();
  } else if (p.selectionText) {
    const sel = p.selectionText;
    items.push(
      { label: 'Copy', role: 'copy' },
      { label: `Search for “${truncate(sel, 30)}”`, click: () => b.tabs.create(b.searchUrl(sel), { afterId: tab.id }) },
      { label: 'Ask mate about the selection', click: () => b.askMate({ selection: sel }) },
    );
    sep();
  }

  if (!p.linkURL && !p.selectionText && !p.isEditable && p.mediaType !== 'image') {
    const nav = wc.navigationHistory;
    items.push(
      { label: 'Back', enabled: nav.canGoBack(), click: () => nav.goBack() },
      { label: 'Forward', enabled: nav.canGoForward(), click: () => nav.goForward() },
      { label: 'Reload', click: () => b.tabs.reload(false, tab) },
      { type: 'separator' },
      { label: 'Bookmark this page', click: () => b.toggleBookmark(tab) },
      { label: 'Ask mate about this page', click: () => b.askMate({}) },
    );
    if (/^https?:/.test(wc.getURL())) {
      items.push({ label: 'View page source', click: () => b.tabs.create('view-source:' + wc.getURL(), { afterId: tab.id }) });
    }
    sep();
  }

  const extItems = b.ext ? b.ext.contextItems(wc, p) : [];
  if (extItems.length) { items.push(...extItems); sep(); }
  items.push({ label: 'Inspect', click: () => wc.inspectElement(p.x, p.y) });
  Menu.buildFromTemplate(items).popup({ window: b.win });
}

/** Right-click in the browser's own UI (address bar, sidebar composer): plain edit menu. */
function chromeMenu(b, p) {
  if (!p.isEditable && !p.selectionText) return;
  const items = p.isEditable ? [
    { label: 'Undo', role: 'undo', enabled: p.editFlags.canUndo },
    { label: 'Redo', role: 'redo', enabled: p.editFlags.canRedo },
    { type: 'separator' },
    { label: 'Cut', role: 'cut', enabled: p.editFlags.canCut },
    { label: 'Copy', role: 'copy', enabled: p.editFlags.canCopy },
    { label: 'Paste', role: 'paste', enabled: p.editFlags.canPaste },
    { label: 'Select all', role: 'selectAll' },
  ] : [{ label: 'Copy', role: 'copy' }];
  Menu.buildFromTemplate(items).popup({ window: b.win });
}

function tabMenu(b, id) {
  const tab = b.tabs.byId(id);
  if (!tab) return;
  const idx = b.tabs.list.indexOf(tab);
  Menu.buildFromTemplate([
    { label: 'New tab', click: () => b.newTab() },
    { label: 'Reload', click: () => b.tabs.reload(false, tab) },
    { label: 'Duplicate', click: () => b.tabs.create(tab.errorFor || tab.wc.getURL(), { afterId: tab.id }) },
    { label: tab.wc.isAudioMuted() ? 'Unmute tab' : 'Mute tab', click: () => { tab.wc.setAudioMuted(!tab.wc.isAudioMuted()); b.tabs.changed(); } },
    { label: 'Bookmark tab', click: () => b.toggleBookmark(tab) },
    { type: 'separator' },
    { label: 'Close tab', accelerator: 'Ctrl+W', click: () => b.tabs.close(tab.id) },
    { label: 'Close other tabs', enabled: b.tabs.list.length > 1, click: () => b.tabs.list.filter((t) => t !== tab).forEach((t) => b.tabs.close(t.id)) },
    { label: 'Close tabs to the right', enabled: idx < b.tabs.list.length - 1, click: () => b.tabs.list.slice(idx + 1).forEach((t) => b.tabs.close(t.id)) },
    { label: 'Reopen closed tab', accelerator: 'Ctrl+Shift+T', enabled: b.tabs.closed.length > 0, click: () => b.tabs.reopenClosed() },
  ]).popup({ window: b.win });
}

function mainMenu(b, x, y) {
  const t = b.tabs.active;
  Menu.buildFromTemplate([
    { label: 'New tab', accelerator: 'Ctrl+T', click: () => b.newTab() },
    { label: 'Reopen closed tab', accelerator: 'Ctrl+Shift+T', enabled: b.tabs.closed.length > 0, click: () => b.tabs.reopenClosed() },
    { type: 'separator' },
    { label: 'History', accelerator: 'Ctrl+H', click: () => b.openInternal('history') },
    { label: 'Bookmarks', accelerator: 'Ctrl+Shift+O', click: () => b.openInternal('bookmarks') },
    { label: 'Downloads', accelerator: 'Ctrl+J', click: () => b.openInternal('downloads') },
    { type: 'separator' },
    { label: 'Find in page…', accelerator: 'Ctrl+F', click: () => b.send('ui:find') },
    { label: 'Zoom in', accelerator: 'Ctrl+=', click: () => b.tabs.zoom(1) },
    { label: 'Zoom out', accelerator: 'Ctrl+-', click: () => b.tabs.zoom(-1) },
    { label: 'Reset zoom', accelerator: 'Ctrl+0', click: () => b.tabs.zoom(0) },
    { label: 'Print…', accelerator: 'Ctrl+P', enabled: Boolean(t), click: () => t && t.wc.print() },
    { type: 'separator' },
    { label: 'Toggle mate sidebar', accelerator: 'Ctrl+B', click: () => b.send('ui:toggle-sidebar') },
    { label: 'Full screen', accelerator: 'F11', click: () => b.win.setFullScreen(!b.win.isFullScreen()) },
    { label: 'Developer tools', accelerator: 'F12', enabled: Boolean(t), click: () => t && t.wc.toggleDevTools() },
    { type: 'separator' },
    { label: 'Settings', click: () => b.openInternal('settings') },
    { label: 'Mail, calendar and Paperclip', click: () => b.openInternal('accounts') },
    { label: 'Models and serving', click: () => b.openInternal('models') },
    { label: 'Extensions', click: () => b.openInternal('extensions') },
    { label: 'Keyboard shortcuts', click: () => b.openInternal('settings', '#shortcuts') },
    { type: 'separator' },
    { label: 'Quit', accelerator: 'Ctrl+Q', click: () => b.quit() },
  ]).popup({ window: b.win, x: Math.round(x), y: Math.round(y) });
}

/** The toolbar puzzle button: installed extensions + where to get more. */
function extensionsMenu(b, x, y) {
  const list = b.ext && b.ext.ready ? b.ext.list() : [];
  const items = list.length
    ? list.map((e) => ({
      label: `${e.name}${e.enabled ? '' : ' (off)'}${e.source === 'firefox' ? '  · Firefox' : ''}`,
      enabled: e.options,
      click: () => b.ext.openOptions(e.key),
    }))
    : [{ label: b.ext && b.ext.ready ? 'No extensions yet' : 'Loading extensions…', enabled: false }];
  Menu.buildFromTemplate([
    ...items,
    { type: 'separator' },
    { label: 'Manage extensions', click: () => b.openInternal('extensions') },
    { label: 'Chrome Web Store', click: () => b.tabs.create('https://chromewebstore.google.com/category/extensions') },
    { label: 'Firefox add-ons…', click: () => b.openInternal('extensions', '#firefox') },
  ]).popup({ window: b.win, x: Math.round(x), y: Math.round(y) });
}

module.exports = { pageMenu, chromeMenu, tabMenu, mainMenu, extensionsMenu };
