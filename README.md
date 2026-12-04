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
bin/matebrowser-agent-test  # phase 2: Spaces over the control socket vs a local test shop (no SysMate needed)
bin/matebrowser-e2e         # phase 2: real mate turns (live SysMate) browse + approve a purchase
bin/matebrowser-clients     # phase 2: mate-browser CLI (Goose), MCP, and the mate CLI
bin/matebrowser-setup-test  # phase 3: SysMate /api/setup/* (throwaway HOME, fake CalDAV, stub Microsoft)
bin/matebrowser-accounts-test  # phase 3: drives mate://accounts vs a throwaway SysMate on :8770
                               #   REAL=1 also adds a real mail account + calendar (throwaway HOME) and runs mate-setup test
```

`e2e` and `clients` bind the REAL control socket so the live SysMate can reach them: close
Mate Browser first (they refuse to take a live socket and would fail). Both reset/use
SysMate's shared session.

The smoke test writes screenshots to `~/.cache/matebrowser-dev/`. `CHAT=1` sends two
messages into SysMate's shared session (one asks to restart `mate-reminders.timer` and
the test clicks **Reject**). Reset the session afterwards if you care about its history.

## Files

| Path | What |
|---|---|
| `~/.config/matebrowser/config.json` | All per-user settings (search engine, homepage, SysMate URL, sidebar, downloads dir, adblock). Created with defaults on first run. |
| `~/.config/matebrowser/token` | Control-socket token (mode 600), created on first run. SysMate's `browsertool.py` reads it. |
| `$XDG_RUNTIME_DIR/matebrowser.sock` | Control socket (mode 600) for agent Spaces. `MATEBROWSER_SOCK` overrides it (tests). |
| `~/.cache/matebrowser/shots/` | Screenshots the agent takes in Spaces. |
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
  spaces.js      agent Spaces: hidden offscreen windows in persist:main, peek frames, badges
  cdp.js         webContents.debugger driver: AX snapshot with [ref]s, click/type/select/key/...
  control.js     Unix control socket + token, approval tokens, step runner
  risk.js        what needs approval (submit/buy/send/eval/deny-listed) and what is refused (passwords)
src/preload/   chrome.js (browser UI), pages.js (all tabs; only exposes an API on mate:// pages), popup.js
src/renderer/  browser UI: tab strip, toolbar, find bar, mate sidebar, address-bar popup
src/pages/     mate://newtab, history, bookmarks, downloads, settings, accounts, error
test/smoke.js  driven end-to-end test (phase 1)
test/agent.js, e2e.js, clients.js   phase 2 tests (see Run)
test/setup_api.py, accounts.js       phase 3 tests (see Run)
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

## Agent browsing (phase 2)

- A **Space** is a hidden `BrowserWindow` with `offscreen: true`, `focusable: false`, in the same
  `persist:main` session as the tabs, so the agent is signed in wherever the user is. Offscreen
  rendering keeps requestAnimationFrame, IntersectionObserver and screenshots working (a detached
  `WebContentsView` paints nothing, and a view parked off-window on Wayland paints only sometimes).
  The window is never shown, so it can't take focus. Permission prompts, JS dialogs and "leave
  page?" are all auto-denied or dismissed, and links that open new windows stay in the Space.
- **Peek**: clicking a badge in the tab strip streams the Space's paint frames (JPEG, ~5 fps) into
  an `<img>` at the top of the sidebar. It's read-only by construction. *Open as tab* loads its URL
  in a normal tab.
- **CDP** via `webContents.debugger` (no port). The debugger is attached lazily after the first
  load (`Page.enable` never answers on a window that hasn't loaded anything). Every command has a
  timeout and retries once if a cross-site navigation swapped the renderer. Refs map to
  `backendDOMNodeId` and stay stable until the page navigates. Clicks are real mouse events at the
  element's centre. If something covers the element (a cookie banner), it falls back to a JS
  `click()` and says so.
- **Risk** is enforced in Electron, not just in SysMate. A risky step runs only with a one-time
  token from `classify`. The token is bound to the exact call, the Space and the element (backend
  node + host), and expires in 15 minutes. mate's agent gets one by showing the user an approval
  card. MCP and the `mate-browser` CLI never get one, so they can only do the low-risk things.

## Accounts setup (phase 3)

- `mate://accounts` (Settings → mate → *Mail, calendar and Paperclip*, or the ☰ menu): mail accounts
  with the provider help text, Outlook device-code sign-in (code + link shown in the page, polled),
  Nextcloud calendar (connect, then pick which calendars mate reads and where new events go),
  Paperclip key, and *Test everything*.
- It calls SysMate's `/api/setup/*` through main (`sysmate.setup()`), which refuses unless the
  SysMate address is loopback, so secrets never leave the machine. Only the `mate://accounts`
  frame may use the `pages:setup` IPC. Secret fields are cleared after sending and are never
  sent back by SysMate.
