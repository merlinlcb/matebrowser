# Mate Browser

A desktop browser (Electron) with SysMate's assistant **mate** in a sidebar. SysMate
(`~/sysmate`) stays the brain; this is a front end for it. See `docs/PLAN.md` for the
roadmap and `docs/STATUS.md` for progress.

## Run (dev)

```
npm install            # on the host (node from ~/.nvm)
bin/matebrowser        # works from inside the VSCodium Flatpak too (re-execs on the host)
bin/install-dev.sh     # adds "Mate Browser" to the app menu, pointing at this checkout
bin/matebrowser-smoke  # smoke test with a throwaway profile; CHAT=1 also runs a real SysMate turn
```

The smoke test writes screenshots to `~/.cache/matebrowser-dev/`. `CHAT=1` sends two
messages into SysMate's shared session (one asks to restart `mate-reminders.timer` and
the test clicks **Reject**). Reset the session afterwards if you care about its history.

## Files

| Path | What |
|---|---|
| `~/.config/matebrowser/config.json` | All per-user settings (search engine, homepage, SysMate URL, sidebar, downloads dir, adblock). Created with defaults on first run. |
| `~/.config/matebrowser/` (Electron userData) | Profile: `history.json`, `bookmarks.json`, `downloads.json`, `session.json`, `adblock-engine.bin`, plus Chromium's cookies/cache (`Partitions/main`). |

## Layout

```
src/main/      main process
  main.js        window, mate:// protocol, IPC, downloads, permissions, shortcuts, session restore
  tabs.js        tab manager (one sandboxed WebContentsView per tab, partition persist:main)
  sysmate.js     SysMate HTTP client (state, chat SSE, approve, model, sudo, start service)
  menus.js       native context / tab / app menus
  config.js      config file + search engines
  store.js       JSON stores (history, bookmarks, downloads, session)
  adblock.js     @ghostery/adblocker-electron, lists cached 3 days
src/preload/   chrome.js (browser UI), pages.js (all tabs; only exposes an API on mate:// pages), popup.js
src/renderer/  browser UI: tab strip, toolbar, find bar, mate sidebar, address-bar popup
src/pages/     mate://newtab, history, bookmarks, downloads, settings, error
test/smoke.js  driven end-to-end test
```

## Design notes

- All SysMate HTTP goes through the main process; the sidebar renderer has no network
  access (CSP `connect-src 'none'`).
- Every IPC handler checks its sender: the browser UI's webContents for `mate:*` / `tab:*`,
  a `mate://` frame inside one of our tabs for `pages:*`. Web pages can't navigate or
  `window.open` into `mate://`.
- Things that must draw above the page (address-bar suggestions) use a separate overlay
  view, and menus are native. Bars that push the page down (find bar) just change the
  placeholder size, which the renderer reports to main through a ResizeObserver.
- Shortcuts are handled in main via `before-input-event` on every webContents, so they
  work whether the page, the toolbar or the sidebar has focus.
- "Share this page" reads the selection in an isolated world (the page's scripts can't
  see or tamper with it) and sends title, URL and selection as a marked context block
  ahead of the message.
