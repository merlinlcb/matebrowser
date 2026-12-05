# Mate Browser: master plan

Approved by Merlin on 2026-12-04. The work happens in **separate chats, one per phase, in order** (phases 1-5 were
the original plan; 6 and 7 were added on 2026-12-04 when Merlin asked for extensions, public repos and Windows).
Each chat starts by reading this file and `docs/STATUS.md`. It ends by updating `STATUS.md` (what was
done, what's left, gotchas) so the next phase starts clean. Don't start a phase until the previous one
is marked done in STATUS.md, and don't do work from a later phase early.

## Goal

A standalone desktop browser (Electron) with SysMate's assistant **mate** built in. It should rival
ego lite (citrolabs/ego-lite, macOS/Windows only), which lets AI agents browse with your logged-in
sessions in their own Spaces without taking over your screen. On top of that it has everything mate
already does (PC/desktop control, mail, calendar and reminders, documents, Paperclip, homelab report),
GUI setup for accounts and calendar, and a local model that it sets up, lets you pick, and serves to
other apps. It installs alongside SysMate.

## Decisions (settled; don't reopen)

| Topic | Decision |
|---|---|
| Engine | **Electron** (chosen over PySide6/QtWebEngine and Tauri) |
| Relation to SysMate | Browser = new front end. SysMate (`~/sysmate`, Python/FastAPI) stays the brain: agent loop, tools, approvals, model lanes. Don't rewrite SysMate logic in JS. |
| Audience | **Merlin's PC first, shareable later.** Never hard-code personal values: all per-user settings live in one config file (`~/.config/matebrowser/config.json`), with SysMate's config staying in `~/.config/sysmate/`. |
| Model | All three: (1) set up/download on first run, (2) picker in the browser, (3) served to other apps (via mate-router). |
| Not wanted | mate *as* a browser extension (it's built in). Remote debugging port. Voice/speech. (Running other people's extensions *is* wanted: phase 6.) |
| Location | `~/matebrowser`, its own git repo. Backup rule: repos go to BOTH GitHub and Gitea. Ask Merlin before creating remotes. No Claude attribution trailers on GitHub. |
| Visibility | **Public** (changed 2026-12-04: Merlin will offer it to friends). Never commit secrets or personal values; scan history before any visibility change. |
| Platforms | **Linux and Windows** (added 2026-12-04). New code must be OS-agnostic (path.join, no shell-outs without a per-OS branch). The Windows port itself is phase 7. |
| Testing | Tests never show a window or take focus (Merlin games on this PC): launchers source `bin/test-display.sh` (headless `cage`). |

## Architecture

```
Mate Browser (Electron)                         SysMate (Python, ~/sysmate)
┌───────────────────────────────────┐           ┌───────────────────────────────┐
│ Your tabs  │  mate sidebar (chat, │  HTTP     │ app.py :8760 (/api/chat SSE,  │
│            │  approvals, picker)  │ ────────► │   /api/approve, /api/state…)  │
│ Agent Spaces (hidden tabs, same   │           │ agent.py routing + lanes +    │
│  session, never take focus)       │ ◄──────── │   one-heavy-model rule        │
│ CDP per tab via webContents.      │ control   │ tools.py (+ browser_* tools)  │
│  debugger: snapshot/click/type    │ socket    │ mate_setup → shared w/ API    │
│ Settings + first-run wizard       │           │ mate-router :8762 (serve)     │
└───────────────────────────────────┘           │ mcp_server :8761 (OWUI/Disc.) │
                                                └───────────────────────────────┘
```

- **Tabs**: each tab is a `WebContentsView`. All share one persistent session (`persist:main`), so
  logins are shared with agent Spaces.
- **Agent Spaces**: `WebContentsView`s not attached to the window (offscreen), same session. They can
  be "peeked" (attached read-only to a panel) to watch the agent. They never take keyboard focus.
- **Automation**: `webContents.debugger.attach()` gives CDP inside the process. Snapshot = compact
  accessibility tree with numeric refs (`[12] button "Add to cart"`), capped in size. Actions are
  batched in one call.
- **Control socket**: Electron listens on a Unix socket (`$XDG_RUNTIME_DIR/matebrowser.sock`, mode
  600, plus a token from `~/.config/matebrowser/token`). SysMate's new `browser_*` tools forward over
  it, so the sidebar, `mate` CLI, MCP (OWUI/Discord) and Claude Code/Goose all use one path and one
  approval system.
- **Safety**: same tiers as SysMate. Snapshot/read/navigate/scroll/open-in-Space are `low_risk`.
  Form submit, purchases/checkout, sending messages, JS eval, and any action on a deny-listed domain
  (banking, the mail webmail hosts mate already handles via IMAP) need an approval card. The model
  never types into `type=password` fields and never reads cookies or storage.

## SysMate facts each phase needs

- Code: `~/sysmate`; read its `README.md` before changing it. Back up the tree before any change
  (`tar czf ~/sysmate.bak-pre-<phase>-<date>.tgz`), same as earlier work.
- Services (systemd **user**): `sysmate.service` (:8760), `mate-mcp.service` (:8761),
  `mate-router.service` (:8762), `mate-reminders.timer`, `ollama.service` (GPU :11434),
  `ollama-cpu.service` (:11436), `strata.service` (:8090) / `strata-coder` (:8091).
- API used by the sidebar: `POST /api/chat {message}` → SSE frames; `POST /api/approve {id,approved,note}`;
  `GET /api/state` (model, models, auto_approve, sudo); `POST /api/model {model}`; `POST /api/reset`;
  `GET /api/history`; `GET /api/dashboard`; sudo unlock/lock. `static/app.js` is the reference client
  for the SSE frame types.
- **One session, one turn at a time**: app.py has a single `SESSION` and `TURN_LOCK` (409 if busy).
  The sidebar shares it with the SysMate web UI. Fine for phase 1; revisit if Spaces need their own.
- Tools: one decorated function in `tools.py` auto-registers into the UI and the model schema.
  `Tool.low_risk` = no approval card. `agent.route()` picks keyword groups (system/desktop/mail/
  calendar/docs); add a `browser` group, and keep the schema budget small (~6K tokens).
- Model policy (hard rule after a 2026-12-01 freeze): **one heavy model at a time**. If Strata is
  loaded or busy, queue into Strata; CPU lane only with ≥20 GB free; never load another model on top.
  Never leave <4 GB VRAM free. Anything the browser does with models goes through `agent.resolve_lane`
  / mate-router, never straight to Ollama.
- Secrets live in `~/.config/sysmate/` with mode 600 and are never sent to the model.
- Host vs sandbox: Claude runs inside the VSCodium Flatpak. Node/npm are on the HOST
  (`~/.nvm/versions/node/v24.13.0`). Run builds and Electron with `flatpak-spawn --host`. Tool
  validation for SysMate also runs on the host (`flatpak-spawn --host ~/sysmate/.venv/bin/python`).
- Bazzite (Fedora atomic, KDE Wayland): run Electron with `--ozone-platform-hint=auto`. Don't layer
  rpm packages for this.

## Phases

### Phase 1: Browser shell + mate sidebar
Scope:
- Electron app scaffold (package.json, main/preload/renderer, contextIsolation on, no nodeIntegration
  in web content, sandboxed tabs).
- Tabs (`WebContentsView`), address/search bar (default search engine set in config; Merlin has SearXNG
  at :8888 locally as an option), back/forward/reload, keyboard shortcuts (Ctrl+T/W/L/Tab, etc.).
- History, bookmarks, downloads (stored locally in the app data dir), find in page, zoom.
- Ad/tracker blocking (e.g. `@ghostery/adblocker-electron`).
- mate sidebar: chat against `/api/chat` SSE, approval cards via `/api/approve`, model picker via
  `/api/state` + `/api/model`, reset, sudo unlock. A "share this page" button sends the current URL +
  title (and selected text) as context in the message.
- Shows a clear "SysMate is not running" state with a Start button (`systemctl --user start sysmate`).
- Run script / `.desktop` for dev use.
Done when: Merlin can use it as a daily browser for normal sites, the sidebar can do any mate task, and
approvals work.

### Phase 2: Agent browsing (the ego lite part)
Scope:
- CDP layer: attach the debugger per view; AX-tree snapshot with refs and a size cap; actions click /
  type / select / key / scroll / wait-for-navigation / wait-for-text / read-text / screenshot;
  batched `act` script, so one call runs many steps.
- Spaces: create/list/close; each agent run gets a Space; peek panel; tab strip badge showing which
  Space is active and what it's doing.
- Control socket server in Electron + token auth.
- SysMate: `browser_*` tools in `tools.py` (forwarding client), risk tiers as above, domain
  allow/deny list in config, `browser` routing group in `agent.route`, system prompt notes. Expose
  the low-risk ones in `mcp_server.py` (as with the others: approval-needed ones withheld) and write
  a skill in `~/.agents/skills/mate-browser` for Goose/Claude Code.
- Bench a few real tasks with the default local model and Strata (`bench.py` style: right tool, right
  params) before calling it done.
Done when: "find X on site Y while I keep browsing" works end to end from the sidebar, `mate` CLI and
Goose, without stealing focus.

### Phase 3: Setup GUI (mail, calendar, Paperclip)
Scope:
- Refactor `~/sysmate/mate_setup.py` into a module of functions (no `input()` in the logic) that both
  the CLI and new `app.py` endpoints `/api/setup/*` use. The CLI must keep working exactly as before.
- Browser settings pages (`mate://settings` style, served by the app, not the web): mail accounts
  add/list/remove with the provider help text, Outlook device-code sign-in flow shown in the page,
  Nextcloud calendar, Paperclip key, "Test everything".
- Secrets: POST over localhost only, written by SysMate with mode 600, never echoed back or logged.
Done when: everything `mate-setup` does can be done from the browser, and `mate-setup test` passes for
accounts added through the GUI.

### Phase 4: Model (install, pick, serve)
Scope:
- First-run wizard: detect GPU/VRAM/RAM, detect Ollama/Strata, recommend a model from SysMate's
  benchmark results (README "Model notes"), pull with a progress bar (Ollama `/api/pull` streaming),
  quick tool-call self-test.
- Picker: GPU/CPU/Strata/auto lanes with what's loaded and the VRAM/RAM headroom (obeying the
  one-heavy-model rule).
- Serve: settings page for mate-router (:8762): on/off, bind address (localhost default), API key
  show/rotate, copyable OpenAI base URL + example. Shareable-later: none of this assumes Strata exists.
Done when: a fresh profile (no models) can go from first launch to a working mate, and another app can
use the served endpoint.

### Phase 5: Packaging + install alongside SysMate
Scope:
- Package with electron-builder (AppImage or unpacked dir in `~/.local/share/matebrowser`) + `.desktop`
  + icon (Merlin logo v2 family).
- One `install.sh` that installs/updates SysMate (venv via uv, user units) and the browser, and is
  idempotent with a clean uninstall. Option to set it as the default browser.
- Config audit: grep for hard-coded `/var/home/merlin`, IPs, account names; move them to config.
- Optional: import Chrome/Chromium bookmarks and cookies (Linux keyring "Safe Storage" decryption).
- Notes for the later Flatpak (not built now).
Done when: install on a fresh user account works, and a reinstall over an existing one keeps data.

### Phase 6: Extensions (+ public repos)  *(added 2026-12-04)*
Scope:
- Chrome Web Store extensions: install from the store page's own button and by link/ID, auto-update,
  enable/disable/remove, options pages, toolbar action buttons with popups and badges, extension
  context-menu items, chrome.tabs/windows mapped onto Mate Browser tabs.
- Firefox add-ons from addons.mozilla.org in a "compatibility mode" (hash-checked download,
  webextension-polyfill, manifest conversion, clear notes on what won't work).
- mate://extensions page; agent Spaces may never install anything.
- SysMate GitHub/Gitea remotes created and pushed; all four repos made public after a history scan.
Done when: real Chrome Web Store and AMO installs work and earlier suites still pass.

### Phase 7: Windows support  *(planned, not started)*
The browser is mostly portable already; SysMate is not. Inventory from the phase 6 audit:
- **Browser**: control socket is a Unix socket under `$XDG_RUNTIME_DIR` (use a named pipe
  `\\.\pipe\matebrowser-<user>` on Windows; token file ACL instead of chmod 600);
  `sysmate.startService()` uses `systemctl --user`/`flatpak-spawn` (Windows: a Scheduled Task or a
  per-user service via NSSM/WinSW, or just spawn SysMate as a child process); Chrome import reads
  Linux profile paths and `secret-tool` (Windows: `%LOCALAPPDATA%\Google\Chrome\User Data`, key in
  `Local State` decrypted with DPAPI, cookies v10 = AES-GCM); config dir `~/.config` → `app.getPath`;
  electron-builder `nsis` target + icon .ico; `install.ps1` counterpart to `install.sh`;
  default-browser registration via the installer.
- **SysMate** (bigger job): `tools.py` system tools are Linux-specific (systemctl, journalctl,
  rpm-ostree, flatpak, /proc, /sys, wl-copy/wl-paste, kscreen-doctor, sudo/pkexec in `runner.py`).
  Plan: split tools by platform (`tools_linux.py` / `tools_windows.py` with PowerShell equivalents:
  Get-Service, Get-WinEvent, winget, Get-CimInstance, Set-Clipboard), register only the current
  platform's tools, keep the schema budget. `agent.py`/`model_setup.py` GPU/RAM probes need a
  Windows path (nvidia-smi works; AMD via DXGI/`Get-CimInstance Win32_VideoController`; RAM via psutil).
  Units → Windows equivalents. mail/calendar/docs/Paperclip/router/MCP are plain Python and should run as is.
- **Ollama**: has a Windows build; `model_setup` must find it at `%LOCALAPPDATA%\Programs\Ollama`.
- Tests: the Electron suites need a Windows runner (a VM or GitHub Actions `windows-latest`); SysMate
  unit-level checks under `pytest` on both OSes.
Done when: a fresh Windows 11 user can install with one script, chat with mate, browse with
extensions, and the agent Spaces work; Linux suites still pass.
