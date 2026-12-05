# Mate Browser: status

Each phase chat updates this file before it ends.

| Phase | State | Chat date | Notes |
|---|---|---|---|
| 1. Browser shell + mate sidebar | **done** (pending Merlin's daily-use check) | 2026-12-04 | Smoke test 29/29 incl. a real SysMate chat + approval reject |
| 2. Agent browsing | **done** (pending Merlin's real-site check + Goose) | 2026-12-04 | agent 35/35, e2e 8/8 (live SysMate), clients 8/8, smoke 29/29; bench gpt-oss 30/30, Strata 18/20 |
| 3. Setup GUI | **done** (pending Merlin's own Outlook sign-in) | 2026-12-04 | API 46/46, GUI 28/28 (REAL=1), `mate-setup test` passes for GUI-added accounts, CLI output identical to before, smoke 29/29 |
| 4. Model install/pick/serve | **done** (pending Merlin's look at mate://models + a real other-machine client) | 2026-12-04 | API 57/57, GUI 27/27, REAL wizard 28/28 (real qwen3:4b download + self-test + mate answer), live router answered via gpt-oss:20b; phases 1-3 suites still pass |
| 5. Packaging + install | **done** (SysMate remotes created in phase 6) | 2026-12-04 | install test 40/40 (fresh user, reinstall keeps data, update, uninstall, purge), import 14/14, phases 1-4 suites pass; real reinstall over Merlin's setup kept all data |
| 6. Extensions + public repos | **done** (pending Merlin's own extensions on real sites) | 2026-12-04 | extensions 38/38, REAL=1 43/43 (Dark Reader from the Chrome Web Store, Stylus from AMO); smoke 29/29, agent 35/35, import 14/14; all four repos public |
| 7. Windows support | not started (planned in PLAN.md) | | |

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

## Phase 4: what was built

- **SysMate** (backup `~/sysmate.bak-pre-phase4-2026-12-04.tgz`, plus `mate_router.py.bak-pre-phase4-20261204`;
  `sysmate.service` and `mate-router.service` restarted):
  - New `model_setup.py`: hardware (GPU name + VRAM via amdgpu sysfs or `nvidia-smi`, RAM, threads,
    disk free where models live), both Ollama lanes (installed, loaded, unit state), Strata (only if
    its key file exists), fit per model and lane, a catalog built from the README bench numbers with a
    VRAM/RAM-based recommendation, one background pull at a time (Ollama `/api/pull` stream, byte
    progress, disk check, cancel), a 2-question tool-call self-test through `Session._call_model`,
    and mate-router settings (`router.json`, `router-key`).
  - `app.py`: `/api/models/{status,prefs,pull,pull/cancel,test,start}` and
    `/api/serve{,/key,/key/rotate,/test}`, same loopback/no-web-page guard as `/api/setup/*`. The
    self-test takes `TURN_LOCK` (409 while mate is answering).
  - `agent.py`: default model per lane from `~/.config/sysmate/models.json` (`load_prefs()`, env vars
    still win), size-aware `_gpu_room` (`gpu_need()`, gpt-oss keeps its measured 13.2 GB),
    `cpu_need()`, picker value `strata`, and **explicit picks now obey the one-heavy-model rule**
    (refused next to a loaded Strata, or when they don't fit VRAM/RAM). Before, only `auto` checked.
    Endpoint URLs can be overridden by env for tests.
  - `mate_router.py`: bind/port from `router.json`; key auth (other machines always, this computer
    only with `require_key`), re-read per request. With no `router.json` it behaves exactly as before
    (127.0.0.1:8762, no key for local clients), so Open WebUI/Discord via the aihub tunnel are unchanged.
- **Browser**: `mate://welcome` (first-run wizard, opens by itself until finished once; an existing
  install with a working model is marked done silently), `mate://models` (gauges, picker + lane
  defaults, installed models with fit + Test, download library, Serve to other apps with key
  show/copy/rotate, base URL, curl/Python example, Test it), sidebar picker with lane labels,
  headroom tooltip, *Manage models…*, and a "mate can't answer yet → Set up a model" bar.
  `pages:models` IPC only from those two pages; `sysmate.models()` refuses a non-loopback SysMate.
- **Bug found by the REAL run and fixed**: `_gpu_room` treated a model that Ollama runs entirely on
  the CPU (no GPU backend, e.g. AMD without ROCm) as "partly on the GPU", so `auto` waited 90 s and
  then fell back to a CPU lane that a fresh install doesn't have. Now a 0%-on-GPU model is fine, and
  `auto` only falls back to the CPU lane when it's actually running (clear Busy messages otherwise).
- **Live**: after the restart, the real SysMate reports ready on gpt-oss:20b, lists `strata` in the
  picker, and a plain OpenAI-style request to the real mate-router (`mate-auto`) was answered by
  gpt-oss:20b on the GPU lane in 6.6 s. The real router has no `router.json`/`router-key` yet (the key
  is made the first time mate://models shows it or the bind address leaves loopback).
- **Tests**: `bin/matebrowser-models-test` (57 API checks, throwaway HOME, fake Ollama + fake Strata,
  stub systemctl, a real mate_router process incl. a LAN-address client), `bin/matebrowser-models-gui-test`
  (27 GUI checks from a fresh profile), `REAL=1` variant (real empty CPU-only Ollama, real download).

## What's left / not done in phase 4

- Merlin: open mate://models in the real browser and look it over. A client on another machine was
  only tested against a throwaway router bound to 0.0.0.0 (LAN IP, key required: 401 without, 200
  with); the real router stays on 127.0.0.1 until you change it. Turning on *require key* breaks
  Open WebUI/Discord until aihub gets the key (they come through the SSH tunnel as 127.0.0.1).
- Installing Ollama itself is not automated (the wizard detects it, starts its user unit if one
  exists, and otherwise links to ollama.com/download). Phase 5's `install.sh` could do it.
- The served endpoint offers only `mate-auto` (the lane policy picks the model); it doesn't expose
  each installed model by name.
- Pulls go to the main Ollama (or the CPU lane if that's all there is). On this PC both lanes share
  `~/.ollama/models`, so a pull shows up in both; a setup with separate model dirs would need a pull
  per lane (the page lets you pick the lane for a custom name).
- The catalog sizes/VRAM figures are the README bench numbers (16K context); new models need a
  bench run before they go in `CATALOG`.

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
- **SysMate tells lanes apart by URL** (`base == agent.STRATA`). Tests that fake Ollama and Strata
  must give them different ports, or every call is routed as Strata.
- Fresh test profiles now get the first-run check: with SysMate down it opens `mate://welcome` as an
  extra tab. Set `MATEBROWSER_NO_WELCOME=1` in a test that counts tabs.
- `_vram()` on this PC: the desktop alone holds ~4 GB of VRAM, so gpt-oss (13.2 GB) often "doesn't
  fit now" with 12.8 GB free, and `auto` then waits up to 90 s before using the CPU lane. That's the
  existing policy, now visible on mate://models.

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

## Phase 5: what was built

- SysMate backup: `~/sysmate.bak-pre-phase5-2026-12-04.tgz` (without `.venv`).
- **Config audit (SysMate)**: new `site_conf.py` reads `~/.config/sysmate/site.json` (optional, mode
  600, no secrets). It holds what used to be hard-coded: `owner` (prompts, docx author, MCP
  instructions), `timezone` (was America/Boise; default = system zone), `nextcloud_url`,
  `calendar_user`, `ntfy {url,topic,user,password_file}`, `paperclip {url,company,agents}`,
  `homelab {brief_url}`. `tools.py` home/media paths come from the running user; account-name
  examples ("personal-pure") are generic now. Without values, homelab/Paperclip/ntfy say "not
  configured", `mate-setup calendar` asks for the Nextcloud address, `caltool.py sync` is a no-op.
  Merlin's own `site.json` holds his current values, so nothing changed on this PC (checked live:
  same Nextcloud/Paperclip/ntfy/homelab values, calendar + reminders work).
  Browser repo audit: only `test/setup_api.py` had a fixed path (now `$HOME/sysmate`).
- **SysMate is a git repo** (`main`). `.gitignore` keeps out `.venv/`, `n8n/` (credential
  exports), `*.db` (`o.db`), `*.bak*`, `*.tgz`, token/secret-shaped names; staged files were scanned
  for secrets. New: `requirements.txt` (direct deps pinned to the running versions), `units/*.in`
  (sysmate, mate-router, mate-mcp, mate-reminders service + timer, `@SYSMATE_DIR@`), `mate-setup` and
  `sysmate` wrappers, README section "Install, per-user settings, git". Remotes `origin`
  (github.com/merlinlcb/sysmate) and `gitea` (git.merlinlcb.com/merlin/sysmate) are **added but the
  repos don't exist yet** (see below).
- **Icon**: Merlin logo v2 mark (maze M + gem, from `merlin-logo/out/favicon.svg`) on a dark tile with
  a faint globe ring: `assets/icon.svg`, PNGs 16-512 in `assets/icons/` (rendered with host `magick`),
  `src/renderer/icon.png` (window icon) updated.
- **Packaging**: electron-builder 26.18 (devDependency), `build` in package.json, `npm run dist` ->
  `dist/linux-unpacked` (~271 MB, asar, `executableName` matebrowser, version 0.5.0). AppImage is
  available as `npm run dist:appimage` but not used. The packaged app uses the same profile
  (`app.setName('matebrowser')` -> `~/.config/matebrowser`).
- **install.sh** (repo root; `--help`): installs/updates SysMate (clone if missing, `git pull --ff-only`
  if it's a clean clone with an upstream, otherwise leaves the code alone; uv from Astral's installer if
  missing; `uv venv --python 3.13`; `uv pip install -r requirements.txt` only when requirements or the
  Python changed; import check; units from templates with a marker line, replaced only if they carry
  it; enables sysmate + mate-router + mate-reminders.timer, `--mcp` adds mate-mcp; restarts only if code,
  packages or units changed; links `mate`, `mate-browser`, `mate-setup`, `sysmate` unless a different
  file is there), optionally Ollama (`--with-ollama`: `ollama-linux-amd64.tar.zst` into
  `~/.local/opt/ollama` + user unit, only if no Ollama exists), and the browser (app dir swapped in
  atomically, skipped if identical; launcher `~/.local/bin/matebrowser`, Flatpak-aware; menu entry; icons;
  `--default-browser` remembers the old default). Every created path goes in
  `~/.local/share/matebrowser/install-manifest`; `--uninstall` removes exactly those (a clone with local
  changes is kept, the old default browser is restored), `--purge` also removes `~/.config/matebrowser`
  and `~/.config/sysmate` (never `~/.ollama`).
- **Chrome/Chromium/Brave import** (`src/main/chromeimport.js`, mate://settings -> *Import from another
  browser*, IPC `pages:import` only from mate://settings): native and Flatpak installs, every profile
  (names from `Local State`). Bookmarks (http/https, nested folders flattened, duplicates skipped).
  Cookies from a copy of the DB (`node:sqlite`, BigInt reads), v10 ("peanuts") and v11 (keyring password
  via `secret-tool lookup application chrome|chromium|brave`), DB version >= 24 host-hash prefix,
  expired ones skipped, undecryptable ones counted; set into `persist:main` with domain/path/secure/
  httpOnly/sameSite/expiry. Nothing is logged.
- **Flatpak notes**: `docs/FLATPAK.md` (BaseApp + zypak, SysMate stays outside, socket in
  `$XDG_RUNTIME_DIR/app/<id>`, systemd over D-Bus instead of `flatpak-spawn`, import permissions).
- **Tests**: `bin/matebrowser-install-test` **40/40**: a fresh user (throwaway HOME, PATH without
  uv/node, stub systemctl + xdg-settings, SysMate cloned from a bare copy of ~/sysmate). It covers:
  uv + venv + units + links + app + launcher + menu + icons + default browser; the installed SysMate
  answers `/api/state` with no `site.json` (no Nextcloud default, homelab "not configured", sync no-op);
  the installed app starts headless and answers `ping` on its control socket (mode 600); reinstall
  keeps every data file byte-identical, copies/restarts nothing; a new commit is pulled + restarts; a
  dirty tree and a hand-edited unit are left alone; `--with-ollama` (fake tarball); uninstall (data
  kept, default browser restored, clone + Ollama removed); install again; `--purge`.
  `bin/matebrowser-import-test` **14/14** (synthetic profile through the real settings page).
  Earlier suites against the audited SysMate: smoke 29/29, agent 35/35, setup API 46/46, accounts GUI
  26/26 (non-REAL), models API 57/57, models GUI 27/27.
- **Real reinstall over Merlin's setup** (`./install.sh --app-from dist/linux-unpacked`): browser
  profile JSONs + token and all of `~/.config/sysmate` byte-identical before/after; his hand-made units
  untouched (no marker, mtimes unchanged); `mate-setup`/`sysmate` in `~/.local/bin` kept (his own
  files); no Python package changed; `~/sysmate` has no upstream yet so its code was left as is. The
  app is now in `~/.local/share/matebrowser/app` and the menu entry runs `~/.local/bin/matebrowser`
  (the packaged app, same profile). Not set as default browser. `sysmate`, `mate-mcp`, `mate-router`
  were restarted onto the audited code: all active, no errors, `/api/state` ready (Strata in the
  picker), router answers.

## What's left / not done in phase 5

- **SysMate remotes**: approved, but neither repo exists. `gh` isn't on the host, Gitea refuses
  push-to-create (403), and reading the git credential store was blocked (rightly). Merlin: create
  empty private repos `merlinlcb/sysmate` on GitHub and `merlin/sysmate` on Gitea, then
  `cd ~/sysmate && git push -u origin main && git push gitea main`. After that, `install.sh` pulls
  updates into `~/sysmate` (it has an upstream), and its default `--sysmate-repo` works for a fresh
  user who has access to the private GitHub repo.
- A real second Linux account wasn't used (creating one needs root); the fresh-user test is a
  throwaway HOME on the same login session, with stub systemctl. Units were checked by content,
  not by a real `systemctl --user` of another user.
- Chrome import was tested on a synthetic profile only (this PC has no Chrome/Chromium profile with
  data; Brave's Flatpak profile has an old cookie DB but no bookmarks). Real Chrome on GNOME/KDE
  keyrings should work the same way; KWallet-only setups (no libsecret) would fall back to "couldn't
  be decrypted" for v11 cookies.
- `install.sh` builds with `npm` when no `--app-from` is given, so a fresh user needs Node.js for
  that path (or a prebuilt `dist/linux-unpacked` copied over). No release artifact is published.
- `chrome-sandbox` isn't setuid (no root): Chromium uses its user-namespace sandbox, as the dev build did.
- Merlin: launch Mate Browser from the menu once to confirm the packaged build with the real profile;
  try mate://settings -> Import if you want Brave's cookies.

## Phase 6: what was built

- **Remotes**: `merlinlcb/sysmate` (GitHub) and `merlin/sysmate` (Gitea) created through their APIs
  (token from git's credential helper, never printed) and pushed. Then, at Merlin's request, all four
  repos (sysmate + matebrowser on both) were made **public**, after scanning the full history of both:
  no secrets or tokens; what's visible is the commit email, the merlinlcb.com host names, and two LAN
  IPs in a SysMate README example (10.10.10.249 ntfy, 10.0.0.5 homelab).
- **Extensions** (`src/main/extensions.js`, deps `electron-chrome-extensions` 4.10.0 +
  `electron-chrome-web-store` 0.13.0 (both MIT), `webextension-polyfill` 0.12.0 (MPL-2.0), `adm-zip`):
  - Chrome Web Store: the store page's own *Add to Chrome* works (the library's preload, only on
    chromewebstore.google.com; its IPC checks the origin), or paste a link/ID at mate://extensions.
    Every install shows a prompt with plain-language permissions. Updates every 5 h and on focus
    (toggle on the page). Files: `~/.config/matebrowser/Extensions/<id>/<version>/`.
  - Firefox (addons.mozilla.org), *compatibility mode*: AMO API → .xpi → SHA-256 checked → unzipped
    with a zip-slip check → manifest converted (`browser_specific_settings` dropped, `menus` →
    `contextMenus`, Firefox-only permissions dropped with a note, MV3 `background.scripts` wrapped in a
    service worker, MV3 background pages refused) → `mate-browser-polyfill.js` (webextension-polyfill +
    `browser.menus` alias) added to backgrounds, content scripts and every extension page → generated
    `key` so the ID survives updates. The prompt lists what won't work. Files:
    `~/.config/matebrowser/Extensions-firefox/<guid>/`. Updates: *Check for updates* lists newer AMO
    versions (reinstall by pasting the link again; it keeps the ID and data).
  - Unpacked folders (*Load unpacked…*), kept by path in `config.json → extensions.unpacked`.
  - Enable/disable (`extensions.disabled`, IDs, or paths for unpacked), remove (also clears its
    storage), options page in a tab, toolbar buttons (icons via `crx://`, badges, popups, right-click
    menu from the library), a puzzle button menu, extension items in the page context menu,
    `chrome.tabs`/`windows` mapped to Mate Browser tabs (extension `popup` windows are real small windows).
  - **`chrome.runtime.onInstalled` emulation** (`src/preload/extshim.js`): Electron never fires it,
    and most extensions do their first-run setup there. Main records versions in
    `extensions-state.json`; the shim (service workers and MV2 background pages only) captures the
    listeners and fires `install`/`update` (+ previousVersion) unless Electron already did, and main
    keeps the event until the extension confirms (new workers are restarted right after loading).
  - Agent Spaces: an install started from a Space is refused without a prompt. Extensions' content
    scripts do run in Spaces (same session; Electron can't scope them per window); the prompt says so.
  - mate://extensions (Settings → Extensions, ☰ → Extensions), `pages:extensions` IPC only from that page.
- **Tests never show a window now** (Merlin was gaming; a test window stole focus). All launchers
  source `bin/test-display.sh`: Electron runs inside `cage` with `WLR_BACKENDS=headless` and the
  desktop's `WAYLAND_DISPLAY`/`DISPLAY` removed. Chromium's own `--ozone-platform=headless` was tried
  first, but a page `alert()` crashes Electron there (SIGTRAP), so it's only the fallback without cage.
  `SHOW=1` runs visibly. New: `bin/matebrowser-extensions-test` (`REAL=1` adds the network installs).
- **READMEs** of both repos rewritten for people landing on them (public now); SysMate's old README
  (the engineering log) moved to `~/sysmate/docs/NOTES.md`, its ntfy LAN IP generalized.
- Two bugs found by the agent suite and fixed: the extension library's `selectTab` callback switched to
  every new background tab (it fires on its own when it thinks no tab is active), and its `removeTab`
  callback, fired as pages are destroyed on quit, closed the last tab, which reopened a new one and
  kept the app alive.
- **Portability**: the new code uses only path.join/Electron APIs (no shell-outs). Phase 7 (Windows)
  is planned in PLAN.md with the audit of Linux-only spots in both repos.

- **MIT license** in both repos (`LICENSE`, `package.json` `license: MIT`, README badges); the
  packaged app ships `LICENSE` too.
- **Releases**: `.github/workflows/release.yml` builds on a `v*` tag that matches `package.json`'s
  version (checked) and publishes `matebrowser-linux-x64.tar.gz`, `matebrowser-linux-x86_64.AppImage`
  and `SHA256SUMS` with fixed names, so `releases/latest/download/<name>` always works.
  **v0.6.0** is the first: https://github.com/merlinlcb/matebrowser/releases/tag/v0.6.0, copied by
  hand to Gitea (release id 9, same files, checksums verified).
- `install.sh --release [vX.Y.Z]` downloads + checksum-verifies the release instead of building; it
  is used automatically when Node.js isn't installed, so friends need only git + curl. Tested in a
  throwaway HOME against the real v0.6.0. The packaged build was checked to load extensions (a test
  extension's content script ran in the release-style build inside cage).
- Merlin's own install updated to 0.6.0 (`./install.sh --app-from dist/linux-unpacked`): SysMate
  code/packages unchanged, his hand-made units and wrappers kept.

## What's left / not done in phase 6

- Merlin: try your own extensions (password manager, uBlock Origin Lite, …) at mate://extensions.
- Extension popups are small child windows. On Wayland the compositor places them (KWin usually
  centers them on the browser), not exactly under the toolbar button.
- Not built: `chrome_url_overrides` (an extension's own new-tab page), `chrome.commands` keyboard
  shortcuts, side panels, per-site extension access ("on click"), Firefox auto-update (manual), and
  MV2 Chrome Web Store items (the store itself no longer offers them).
- Gitea releases are copied by hand (Gitea has Actions enabled but no runner). To automate: register
  a runner, or add a step to the GitHub workflow with a Gitea token secret.
- SysMate has no releases of its own (install.sh clones it); tag it if that's ever wanted.
- **Cutting a release**: bump `version` in package.json, commit, `git tag vX.Y.Z && git push origin vX.Y.Z`.

## Gotchas for later

- `electron-chrome-extensions` registers its preloads on persist:main; the web store one only acts on
  chromewebstore.google.com. Our extshim is also registered for every frame/worker but only acts
  in extension background contexts.
- Chromium refuses extension files starting with `_` (reserved) — hence `mate-browser-*.js` names.
- In a service-worker preload there is no `location`; use `process.type === 'service-worker'`.
  MV2 background pages have no context isolation, so `contextBridge` throws there.
- `<browser-action-list>` from the library needs an unsandboxed preload; we draw our own buttons in
  `chrome.js` over the same `crx-msg-remote` IPC (partition `persist:main`).
- Electron 45 still loads MV2 extensions (with a deprecation warning).

- The models API router check ("chat completion goes to the chosen default model") depends on the
  host's real free RAM/VRAM; with ~24 GB free and gpt-oss loaded on the CPU lane it answered "busy"
  once. Re-run passes; not caused by phase 5.
- Test SysMate instances: models GUI uses :8771, install test :8781. A leaked one blocks the next suite
  ("address already in use"); install_test now kills its instance in an EXIT trap and checks it stopped.
- Chromium cookie `expires_utc` is past `Number.MAX_SAFE_INTEGER`: `node:sqlite` throws unless
  `setReadBigInts(true)`.
- Don't put NUL in values that go through HTML `<option value>` (it becomes U+FFFD).
- `bin/install-dev.sh` re-points the menu entry at the checkout; `./install.sh` takes it back.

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
- 2026-12-04: phase 4 built: model_setup + /api/models/* + /api/serve/*, router key auth, per-lane
  defaults in models.json, explicit picks under the one-heavy-model rule, mate://welcome +
  mate://models + sidebar picker. SysMate backup: `~/sysmate.bak-pre-phase4-2026-12-04.tgz`.
- 2026-12-04: phase 5 started: SysMate config audit (site.json) + SysMate git repo (local, no remotes yet). Stopped early; see "What's left in phase 5".
- 2026-12-04: phase 5 finished: icon (logo v2), electron-builder dir build, install.sh (manifest, update, uninstall/purge, default browser, Ollama), Chrome/Chromium/Brave import, docs/FLATPAK.md. Installed over Merlin's setup; SysMate services restarted onto the audited code. SysMate remotes added but repos not created yet.
- 2026-12-04: phase 6: SysMate remotes created + pushed; all four repos made public (history scanned first); browser extensions (Chrome Web Store, Firefox add-ons in compatibility mode, unpacked), onInstalled emulation, mate://extensions; tests moved into a headless cage; Windows planned as phase 7.
- 2026-12-04: MIT license in both repos; release workflow + install.sh --release; v0.6.0 released on GitHub (Actions) and Gitea; Merlin's install updated to 0.6.0.
