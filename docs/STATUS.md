# Mate Browser: status

Each phase chat updates this file before it ends.

| Phase | State | Chat date | Notes |
|---|---|---|---|
| 1. Browser shell + mate sidebar | **done** (pending Merlin's daily-use check) | 2026-12-04 | Smoke test 29/29 incl. a real SysMate chat + approval reject |
| 2. Agent browsing | not started | | |
| 3. Setup GUI | not started | | |
| 4. Model install/pick/serve | not started | | |
| 5. Packaging + install | not started | | |

## Phase 1: what was built

- Electron **45.6.1** app (`src/`), contextIsolation on, sandbox on for every webContents, no
  nodeIntegration anywhere. Tabs are `WebContentsView`s in `persist:main`; only the active one is
  attached to the window.
- Tabs: new/close/reopen closed, middle-click close, drag to reorder, tab context menu (duplicate,
  mute, close others/right), favicons, loading spinner, audio indicator, session restore, window
  bounds remembered. Links opened by a page go next to it; `window.open` with features opens a
  real popup window so OAuth sign-ins keep `window.opener`.
- Address bar: URL vs search detection (local hosts/IPs get `http://`), history and bookmark
  suggestions in an overlay popup, inline autofill, Alt+Enter opens a new tab. Search engine is set
  in config (DuckDuckGo default; SearXNG `:8888` preset is in the list).
- History, bookmarks (flat list), downloads (pause/resume/cancel/retry, open, show in folder,
  progress ring in the toolbar), find in page, zoom (also Ctrl+wheel), print, view source, devtools,
  page context menu (spellcheck, open link in new tab, save image, ask mate about link/selection/page),
  permission prompts (camera/mic/location/notifications/external apps; remembered until restart),
  error page for failed loads and crashed tabs.
- Ad/tracker blocking: `@ghostery/adblocker-electron` prebuilt ads+tracking lists, cached 3 days.
- Internal pages `mate://newtab|history|bookmarks|downloads|settings|error`. Settings covers search
  engine, homepage, session restore, adblock, download folder, SysMate URL, clear cache/cookies, and
  the shortcut list.
- mate sidebar (Ctrl+B to toggle, Ctrl+Shift+K to focus, resizable): chat over `/api/chat` SSE with
  tool blocks, approval cards (`/api/approve`, with an optional note, and marked if resolved elsewhere
  or timed out), model picker (`/api/state` + `/api/model`), new chat (`/api/reset`), sudo
  unlock/lock modal, Stop, existing SysMate history loaded on connect, links in answers open as tabs.
  **Share this page** attaches title + URL + selected text. The "SysMate is not running" panel has
  Start (`systemctl --user start sysmate.service`) and Retry, and polls every 4 s while SysMate is down.
- Dev launcher `bin/matebrowser` (re-execs on the host from the Flatpak, `--ozone-platform-hint=auto`),
  `bin/install-dev.sh` (installed: `~/.local/share/applications/matebrowser.desktop` + icon),
  `bin/matebrowser-smoke` (throwaway profile, screenshots to `~/.cache/matebrowser-dev/`).
- No changes to `~/sysmate` in this phase.

## Gotchas for later phases

- **Testing from the Flatpak sandbox:** its `/tmp` is not the host's. Anything run with
  `flatpak-spawn --host` that writes files must write under `$HOME` (e.g. `~/.cache/matebrowser-dev`).
  Don't take full-desktop screenshots (Merlin has several monitors with personal content); capture
  the browser's own views instead (`test/smoke.js` shows how: `require('../src/main/main.js')` exports
  the controller `b`).
- Single-instance lock is per userData dir, so the smoke test can run while the real browser is open.
- `@ghostery/adblocker-electron` takes over `session.webRequest.onBeforeRequest`/`onHeadersReceived`
  for `persist:main` (only one listener per event). Phase 2 needs a request hook too (e.g. the domain
  deny list), so it must chain through the blocker rather than register its own listener.
- The adblocker registers a session `frame` preload; it also runs in `mate://` pages (harmless).
- The UA has `Electron/…` and `matebrowser/…` removed so sites see plain Chrome.
- SysMate session is shared with its web UI (one `TURN_LOCK`); a 409 shows as an error bubble. The
  sidebar's Stop only aborts the stream; the turn keeps running on SysMate's side (same as its web UI).
- `config.json` and the profile both live in `~/.config/matebrowser/` (Electron's default userData for
  the app name). The control-socket token for phase 2 goes there too, per the plan.
- New-tab URL comes back as `mate://newtab/` (with a slash); use `isNewTab()` from `tabs.js`.
- Chromium logs `wayland_wp_color_manager` errors on KWin at startup; they're harmless.

## What's left / not done in phase 1

- Merlin to use it as a daily browser for a while and report issues (Google sign-in in Electron is the
  usual weak spot; the UA cleanup should help).
- Not built (not in scope): multiple windows (Ctrl+N), bookmark folders, password manager,
  per-site zoom persistence across restarts, Chrome import (phase 5).

## Log

- 2026-12-04: plan approved (docs/PLAN.md). Repo created, no code yet, no git remotes yet.
- 2026-12-04: phase 1 built and smoke-tested (29/29 with CHAT=1 against the live SysMate).
- 2026-12-04: private remotes created with Merlin's OK: `origin` = github.com/merlinlcb/matebrowser,
  `gitea` = git.merlinlcb.com/merlin/matebrowser (HTTPS, git `store` helper). Push to both.
