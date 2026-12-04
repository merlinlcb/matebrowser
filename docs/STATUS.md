# Mate Browser: status

Each phase chat updates this file before it ends.

| Phase | State | Chat date | Notes |
|---|---|---|---|
| 1. Browser shell + mate sidebar | **done** (pending Merlin's daily-use check) | 2026-12-04 | Smoke test 29/29 incl. a real SysMate chat + approval reject |
| 2. Agent browsing | **done** (pending Merlin's real-site check + Goose) | 2026-12-04 | agent 35/35, e2e 8/8 (live SysMate), clients 8/8, smoke 29/29; bench gpt-oss 30/30, Strata 18/20 |
| 3. Setup GUI | **done** (pending Merlin's own Outlook sign-in) | 2026-12-04 | API 46/46, GUI 28/28 (REAL=1), `mate-setup test` passes for GUI-added accounts, CLI output identical to before, smoke 29/29 |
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

## Phase 2: what was built

- **Spaces** (`src/main/spaces.js`): each is a hidden `BrowserWindow` with `offscreen: true`,
  `focusable: false`, `skipTaskbar`, in `persist:main`, so the agent shares the user's logins. It
  is muted, its permission prompts are auto-denied, JS dialogs are dismissed through CDP,
  "leave page?" is skipped, and links that open new windows stay in the Space. A new Space past
  `agent.maxSpaces` (4) replaces the longest-idle one. Idle Spaces close after 30 minutes.
  Closing the main window closes all Spaces and quits.
- **Badges** in the tab strip (right side): name, status dot (working/waiting/idle/error) and the
  current activity ("typing into "Search""). Click one to peek, right-click to close.
  **Peek panel** at the top of the sidebar: live JPEG frames from the Space's paint events,
  read-only by construction, with *Open as tab* and *Close*.
- **CDP** (`src/main/cdp.js`, `webContents.debugger`, no port): an AX-tree snapshot with `[ref]`s
  (ref → backendDOMNodeId, stable until navigation; same-process iframes included). It's
  capped at `agent.snapshotChars` (6000), with `find` and `page`. Actions: click (real mouse
  event, or a JS click if covered), type (insertText, optional clear/Enter), select, key,
  scroll, navigate/back/forward/reload, wait, wait_nav, wait_text, read, screenshot
  (`~/.cache/matebrowser/shots/`), and eval.
- **Control socket** (`src/main/control.js`): `$XDG_RUNTIME_DIR/matebrowser.sock` (mode 600) plus
  `~/.config/matebrowser/token` (mode 600, 64 hex chars), newline JSON. Methods: ping, spaces,
  tabs, open, snapshot, act (≤30 steps), classify, close, show. One call per Space at a time.
  It won't take over a socket that another live browser is serving.
- **Risk** (`src/main/risk.js`), enforced in Electron:
  - Needs a one-time approval token: submitting a non-search form, commit-word buttons
    (buy/checkout/place order/pay/send/post/reply/submit/confirm/delete/sign up/subscribe…),
    Enter in a message box or a non-search field, payment-card fields, eval, and *anything* on
    a deny-listed domain, reading included.
  - Refused always: typing into password fields, non-http URLs.
  - Tokens come from `classify`. Each is bound to the call hash, the Space and each flagged
    element (host + backend node), single-use, and expires in 15 minutes.
  - The deny and allow lists live in `config.json` → `agent` and are editable at mate://settings
    → *Agent browsing*.
- **SysMate** (backup `~/sysmate.bak-pre-phase2-2026-12-04.tgz`):
  - `browsertool.py` (socket client, stdlib) and the `mate-browser` wrapper (Flatpak-aware,
    linked in `~/.local/bin`).
  - Tools `browser_open`, `browser_snapshot`, `browser_act`, `browser_spaces` (category and
    routing group `browser`, ~2.5K chars of schema).
  - New `Tool.precheck` hook: agent.py asks the browser before running a browser tool. With a
    reason, it shows an approval card even for low_risk tools (description = the browser's
    reason, command starts with `# …`), and on Approve it appends `--approval TOKEN`.
  - System prompt section "Browsing the web", and MCP instructions updated (all four tools are
    exposed, and risky steps are refused there because there's no token).
  - UIs tag browser tools "browser" instead of "desktop".
  - `bench_browser.py`: canned pages through mate's real request path.
  - Skill: `~/.agents/skills/mate-browser/SKILL.md`.
  - `sysmate.service` and `mate-mcp.service` were restarted to load all this.
- **Tests** (all on the host, throwaway profiles): `bin/matebrowser-agent-test` (35 checks, local
  test shop, no SysMate), `bin/matebrowser-e2e` (real mate turns: found the price in 13 s on
  gpt-oss with no card and the user tab untouched; "Place order" card → reject → nothing,
  approve → ordered), `bin/matebrowser-clients` (mate-browser CLI, MCP, `mate` one-shot CLI).
  e2e and clients bind the real socket: Mate Browser must be closed while they run.
- **Bench** (`bench_browser.py`, 10 cases): gpt-oss:20b 30/30 (median 0.6 s/call); Strata 18/20
  (1.4 s). Strata's two misses: on "close all the spaces" it called `browser_spaces list` first.

## Phase 3: what was built

- **SysMate** (backup `~/sysmate.bak-pre-phase3-2026-12-04.tgz`; `sysmate.service` restarted):
  - `mate_setup.py` is now plain functions (`list_accounts`, `add_account`, `remove_account`,
    `test_account`, `OutlookLogin`, `calendar_connect/list/choose/test`, `paperclip_save/test/remove`,
    raising `SetupError` with a safe message). The CLI is a prompt layer over them. Old and new CLI
    were run side by side with the same scripted input in throwaway HOMEs: output, files and modes
    are identical (apart from Microsoft's per-request trace IDs). Stricter checks (hostnames, control
    chars, calendar slugs) apply only with `strict=True` (the API), so the CLI accepts what it did.
  - `app.py` `/api/setup/*` (list in the SysMate README, "Setup API"). Guard: loopback client +
    loopback Host header + no foreign Origin/Sec-Fetch-Site + JSON-only POSTs. Bodies are parsed by
    hand (FastAPI's 422 echoes input). Secrets are never returned or logged.
  - Outlook in the GUI runs the unchanged `mailtool.py login NAME` in the background, parses the
    code and link from its first line, and the page polls `/api/setup/outlook/{name}`.
- **Browser**: `mate://accounts` (`src/pages/accounts.*`), linked from Settings and the ☰ menu.
  `pages:setup` IPC only from that frame, and `sysmate.setup()` refuses a non-loopback SysMate URL.
- **Tests**: `bin/matebrowser-setup-test` (46 API checks: guard, validation, modes, no-echo, stub
  Microsoft flow incl. cancel, fake CalDAV), `bin/matebrowser-accounts-test` (28 GUI checks against a
  throwaway SysMate on :8770). With `REAL=1` it adds a real Purelymail account and the real Nextcloud
  calendar through the page into the throwaway HOME, and `mate-setup test` there passes.
  Live: `/api/setup/test` on the real config gives 3 mail + calendar all OK.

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
- **Spaces must be offscreen windows.** A detached `WebContentsView` runs input but never paints
  (no screenshots, no rAF). A view attached off-window (x=-5000) on Wayland paints only
  sometimes. Hidden `BrowserWindow({offscreen:true})` does everything reliably.
- **Don't attach the debugger before the first load**: `Page.enable` never resolves on a window
  that hasn't loaded anything (the call hangs forever). `Driver.send()` attaches lazily, every
  command has a timeout, and it retries once after a renderer swap ("target closed").
- `pkill -f <pattern>` via `flatpak-spawn --host` also matches the sandbox's own shell (it's a host
  process too). Use a `[x]yz` pattern.
- SysMate's agent waits on `browsertool.py classify` (≤30 s) before each browser call. If Mate
  Browser isn't running, that returns quickly and the tool then fails with "Mate Browser is not
  running" (exit 2).
- Cross-process iframes (OOPIF, e.g. most embedded payment/login widgets) are not in snapshots.
- JS `confirm()` is always dismissed in Spaces. A site whose flow needs OK on a confirm can't be
  finished by the agent (use *Open as tab*).
- Goose and Claude Code run in Flatpaks without `/run/user` access, hence the `mate-browser`
  wrapper (it re-execs through `flatpak-spawn --host`).

## What's left / not done in phase 1

- Merlin to use it as a daily browser for a while and report issues (Google sign-in in Electron is the
  usual weak spot; the UA cleanup should help).
- Not built (not in scope): multiple windows (Ctrl+N), bookmark folders, password manager,
  per-site zoom persistence across restarts, Chrome import (phase 5).

## What's left / not done in phase 2

- Merlin to try it on real sites from the sidebar (e.g. "find X on site Y while I keep browsing")
  and in **Goose**: the skill and its CLI path were tested, but not through Goose itself, which is a
  GUI Flatpak with no CLI here.
- The mate-mcp change was tested locally over HTTP, not from Open WebUI or Discord.
- Not built: per-Space sessions (all Spaces share the user's logins by design), Space persistence
  across browser restarts, OOPIF snapshots, accepting `confirm()` dialogs, file uploads.

- **`mailtool.py list` exits 0 when a login fails** (per-account `  ! Error` line). `mate-setup test`
  always printed that as `test:   ! ...` instead of `FAILED`. The API counts `!` as a failure.
- Setup endpoints refuse requests that carry an `Origin` other than SysMate's own. Node/Electron
  main-process `fetch` sends none, so any new client must call from main, not from a page.
- Personal values still hard-coded in SysMate, for phase 5's config audit: `DEFAULT_CAL_URL` and
  the help text in `mate_setup.py` (cloud.merlinlcb.com, clip.merlinlcb.com), the `papertool.py`
  API and company id, and the ntfy host in `caltool.py`. The GUI lets you type a different Nextcloud
  address. Paperclip can't be pointed elsewhere yet.

## What's left / not done in phase 3

- No Outlook account exists, so the real Microsoft sign-in was only tested up to Microsoft
  rejecting a made-up client ID (the page showed the error). The code/link/poll path was tested
  with a stub. Merlin: add an Outlook account at mate://accounts to try it for real.
- Paperclip isn't connected (no key yet). Save/test was tested with a stub. A real key goes in at
  mate://accounts → Paperclip.
- SysMate's own web UI has no setup page (not in scope). It could use the same endpoints, since
  same-origin requests are allowed.

## Log

- 2026-12-04: plan approved (docs/PLAN.md). Repo created, no code yet, no git remotes yet.
- 2026-12-04: phase 1 built and smoke-tested (29/29 with CHAT=1 against the live SysMate).
- 2026-12-04: private remotes created with Merlin's OK: `origin` = github.com/merlinlcb/matebrowser,
  `gitea` = git.merlinlcb.com/merlin/matebrowser (HTTPS, git `store` helper). Push to both.
- 2026-12-04: phase 2 built: Spaces + peek + badges, CDP driver, control socket + approval tokens,
  SysMate browser_* tools + precheck gate, MCP, mate-browser CLI + Goose skill, bench. All tests
  pass (see above). SysMate backup: `~/sysmate.bak-pre-phase2-2026-12-04.tgz`.
- 2026-12-04: phase 3 built: mate_setup refactor + /api/setup/*, mate://accounts page, tests (API 46/46,
  GUI 28/28 with REAL=1, smoke 29/29). SysMate backup: `~/sysmate.bak-pre-phase3-2026-12-04.tgz`.
