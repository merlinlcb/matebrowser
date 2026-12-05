<div align="center">

<img src="assets/icons/128x128.png" width="96" alt="Mate Browser icon">

# Mate Browser

**A desktop browser with a local AI assistant built in.**
It can browse for you in the background, signed in as you, while you keep using your own tabs.

![platform](https://img.shields.io/badge/platform-Linux-informational)
![windows](https://img.shields.io/badge/Windows-planned-lightgrey)
![electron](https://img.shields.io/badge/Electron-45-47848F)
![local](https://img.shields.io/badge/AI-runs%20locally-success)
![license](https://img.shields.io/badge/license-MIT-blue)

</div>

---

Mate Browser is the front end for **[SysMate](https://github.com/merlinlcb/sysmate)**, a local assistant
called **mate** that runs on your own model (Ollama). mate lives in a sidebar. It can look after your
PC, read and sort your mail, manage your calendar and reminders, write documents, and browse the web for you.
Nothing goes to a cloud AI.

## Highlights

| | |
|---|---|
| 🧭 **A real everyday browser** | Tabs, history, bookmarks, downloads, find, zoom, session restore, and a built-in ad and tracker blocker. |
| 💬 **mate in the sidebar** | Chat with mate about anything. **Share this page** sends it the page you're on (plus any selected text). |
| 🕵️ **Agent Spaces** | Ask *"find X on site Y"* and mate does it in a hidden Space that uses your logins, never stealing focus. Click its badge to watch live. |
| 🛡️ **Approval cards** | Anything that changes something waits for you: placing an order, sending a message, submitting a form. Banking and webmail sites are read-only to the agent unless you approve. Password fields are off-limits. |
| 🧩 **Extensions** | Install from the **Chrome Web Store** with its own *Add to Chrome* button, or from **Firefox Add-ons** in compatibility mode. |
| 🤖 **Your own model** | A first-run wizard checks your GPU/RAM, recommends a model, downloads it and tests it. Pick models per lane, and share mate with other apps as an OpenAI-compatible endpoint. |
| ✉️ **Point-and-click setup** | Mail (IMAP, Gmail, Outlook sign-in), Nextcloud calendar and Paperclip, all set up from `mate://accounts`. |
| 📥 **Bring your stuff** | Import bookmarks and cookies from Chrome, Chromium or Brave. |

## Install

> **Requirements:** 64-bit Linux with systemd (developed on Bazzite / Fedora Atomic, KDE Plasma,
> Wayland), `git` and `curl`, and a machine that can run a local model (a GPU with 8 GB+ VRAM is
> comfortable; CPU-only works with smaller models). **Windows support is planned.**

```bash
git clone https://github.com/merlinlcb/matebrowser.git
cd matebrowser
./install.sh                    # installs SysMate + the browser; run it again any time to update
```

The installer downloads the ready-made browser from the
[latest release](https://github.com/merlinlcb/matebrowser/releases/latest) and checks its checksum.
If Node.js is installed, it builds the browser from your checkout instead (`--release` forces the download).

Then open **Mate Browser** from your app menu. On first start it walks you through picking and
downloading a model.

<details>
<summary><b>More install options</b></summary>

```bash
./install.sh --release          # use the prebuilt release even if Node.js is installed
./install.sh --release v0.6.0   # a specific release
./install.sh --default-browser  # also make it your default browser
./install.sh --with-ollama      # also install Ollama if you don't have it
./install.sh --mcp              # also run mate's MCP server (for Open WebUI etc.)
./install.sh --uninstall        # remove what it installed; your data stays
./install.sh --uninstall --purge   # ...and remove your settings too (never touches ~/.ollama)
./install.sh --help             # --sysmate-dir, --sysmate-repo, --app-from, --no-start, ...
```

What the installer does: it clones (or updates) SysMate into `~/sysmate`, builds its Python env with
`uv`, installs its systemd **user** services, downloads (or builds) the browser into
`~/.local/share/matebrowser/app`, and adds `~/.local/bin/matebrowser`, a menu entry and icons.
Everything it creates is listed in `~/.local/share/matebrowser/install-manifest`, and uninstall removes
exactly those files. It never overwrites your data or anything you made by hand: hand-made units, a SysMate
tree with local changes, and existing files in `~/.local/bin` are left alone.

</details>

## Using it

| Where | What |
|---|---|
| **Ctrl+B** | Show / hide the mate sidebar (**Ctrl+Shift+K** jumps into it) |
| Tab-strip badges | Agent Spaces at work: click to peek, right-click to close |
| 🧩 toolbar button | Your extensions, the Chrome Web Store, Firefox add-ons |
| `mate://settings` | Search engine, homepage, ad blocking, agent deny/allow lists, import |
| `mate://models` | Models, lanes, downloads, and **Serve to other apps** |
| `mate://accounts` | Mail, calendar, Paperclip |
| `mate://extensions` | Add, turn off, remove extensions |

### Extensions

- **Chrome Web Store:** open the store, press **Add to Chrome**, confirm. They update automatically.
- **Firefox Add-ons:** paste an `addons.mozilla.org` link at `mate://extensions`. Mate Browser is
  Chromium-based, so the add-on is converted (Mozilla's `webextension-polyfill` is added and Firefox-only
  bits are left out). Most work. Before installing, you'll see exactly what won't.
- Every install shows what the extension will be able to do, in plain words.

> Extensions share your session with your tabs and with mate's agent Spaces, so only add ones you trust.

## How it fits together

```
Mate Browser (Electron)                         SysMate (Python, ~/sysmate)
┌───────────────────────────────────┐           ┌───────────────────────────────┐
│ Your tabs  │  mate sidebar (chat, │   HTTP    │ app.py :8760  chat + approvals│
│            │  approvals, picker)  │ ────────► │ agent.py  routing, model lanes│
│ Agent Spaces (hidden, same logins)│           │ tools.py  incl. browser_* tools│
│ CDP per tab (no debug port)       │ ◄──────── │ mate-router :8762 (OpenAI API)│
│ Extensions · settings · wizard    │  control  │ mcp_server  :8761 (MCP)       │
└───────────────────────────────────┘  socket   └───────────────────────────────┘
```

SysMate is the brain: the agent loop, tools, approvals and model lanes. The browser is a front end for it.
The `mate` terminal client, the MCP server (Open WebUI, Discord) and coding agents (Goose, Claude Code via
the `mate-browser` CLI) all reach the same Spaces and the same approval rules.

## Your files

| Path | What |
|---|---|
| `~/.config/matebrowser/config.json` | All browser settings (created on first run) |
| `~/.config/matebrowser/` | Profile: history, bookmarks, downloads, session, cookies, extensions |
| `~/.config/matebrowser/token` | Control-socket token (mode 600) |
| `$XDG_RUNTIME_DIR/matebrowser.sock` | Control socket for agent Spaces (mode 600) |
| `~/.cache/matebrowser/shots/` | Screenshots the agent takes in Spaces |
| `~/.config/sysmate/` | SysMate's settings and secrets (mode 600, never sent to the model) |

---

## For developers

<details>
<summary><b>Run from a checkout</b></summary>

```bash
npm install
bin/matebrowser        # works from inside a Flatpak IDE too (re-execs on the host)
bin/install-dev.sh     # point the app-menu entry at this checkout (install.sh takes it back)
npm run dist           # build dist/linux-unpacked (npm run dist:appimage for an AppImage)
```

**Releases** are built by GitHub Actions (`.github/workflows/release.yml`) when a tag matching
`package.json`'s version is pushed: bump the version, commit, then `git tag v0.7.0 && git push origin v0.7.0`.
Assets: `matebrowser-linux-x64.tar.gz`, `matebrowser-linux-x86_64.AppImage`, `SHA256SUMS`.

</details>

<details>
<summary><b>Tests</b></summary>

Every GUI test runs the real browser with a throwaway profile, **inside a private headless Wayland
compositor** (`cage` with `WLR_BACKENDS=headless`, see `bin/test-display.sh`), so no window ever shows
up or takes focus. Without `cage` they fall back to Chromium's headless mode. `SHOW=1` runs them visibly.
Screenshots go to `~/.cache/matebrowser-dev/`.

| Command | Covers |
|---|---|
| `bin/matebrowser-smoke` | Browser basics + sidebar. `CHAT=1` adds a real SysMate turn |
| `bin/matebrowser-agent-test` | Spaces, CDP actions and approval tokens against a local test shop |
| `bin/matebrowser-e2e` | Real mate turns: browse + approve a purchase (live SysMate) |
| `bin/matebrowser-clients` | `mate-browser` CLI, MCP, `mate` CLI |
| `bin/matebrowser-extensions-test` | Extensions: unpacked, Firefox MV2/MV3, toolbar, popups, menus. `REAL=1` installs real ones |
| `bin/matebrowser-setup-test` | SysMate `/api/setup/*` (fake CalDAV, stub Microsoft) |
| `bin/matebrowser-accounts-test` | `mate://accounts` against a throwaway SysMate. `REAL=1` uses real accounts |
| `bin/matebrowser-models-test` | `/api/models/*`, `/api/serve/*`, router key auth (fake Ollama) |
| `bin/matebrowser-models-gui-test` | First-run wizard + `mate://models`. `REAL=1` downloads a real model |
| `bin/matebrowser-import-test` | Chrome/Chromium import (synthetic profile) |
| `bin/matebrowser-install-test` | `install.sh` as a fresh user: reinstall, update, uninstall, purge (needs `npm run dist`) |

`e2e` and `clients` use the real control socket: close Mate Browser first. They also use SysMate's
shared chat session.

</details>

<details>
<summary><b>Source layout</b></summary>

```
src/main/        main process
  main.js          window, mate:// protocol, IPC, downloads, permissions, shortcuts, session restore
  tabs.js          one sandboxed WebContentsView per tab (partition persist:main)
  sysmate.js       SysMate HTTP client
  spaces.js        agent Spaces: hidden offscreen windows, peek frames, badges
  cdp.js           webContents.debugger driver: AX snapshot with [ref]s, click/type/select/...
  control.js       control socket + token, approval tokens, step runner
  risk.js          what needs approval, what is refused
  extensions.js    Chrome Web Store / Firefox / unpacked extensions
  chromeimport.js  Chrome/Chromium/Brave bookmarks + cookies
  menus.js, config.js, store.js, adblock.js
src/preload/     chrome.js (browser UI), pages.js (mate:// pages only), popup.js, extshim.js
src/renderer/    tab strip, toolbar, find bar, mate sidebar, address-bar popup
src/pages/       mate://newtab, history, bookmarks, downloads, settings, accounts, models,
                 welcome, extensions, error
test/            the suites above, plus fakes (fake_ollama.py, stub_systemctl.sh)
docs/            PLAN.md (roadmap), STATUS.md (what's built, gotchas), FLATPAK.md
```

</details>

<details>
<summary><b>Design notes</b></summary>

- **Isolation everywhere.** `contextIsolation` and `sandbox` are on for every webContents, with no
  `nodeIntegration` anywhere. Web pages get no API at all. `mate://` pages get only the IPC their page
  needs, and every handler re-checks the sender.
- **No network in the UI.** All SysMate traffic goes through the main process. The sidebar has CSP
  `connect-src 'none'`. Setup and model endpoints refuse a non-loopback SysMate, so secrets stay on the machine.
- **Spaces are offscreen windows** in the same session as your tabs, never shown, so they can't take
  focus. Prompts, dialogs and "leave page?" are dismissed, and new windows stay in the Space.
- **CDP without a port.** `webContents.debugger` is attached lazily after the first load. Refs map to
  `backendDOMNodeId`. Clicks are real mouse events, with a JS fallback (reported) when something covers the target.
- **Risk is enforced in the browser, not just in SysMate.** A risky step needs a one-time token bound
  to the exact call, Space and element, valid for 15 minutes. Only mate's approval card can get one.
  MCP and the CLI can't, so they're limited to low-risk actions.
- **Extensions** use [`electron-chrome-extensions`](https://github.com/samuelmaddock/electron-browser-shell)
  and `electron-chrome-web-store`. Mate Browser draws its own toolbar buttons (the browser UI stays
  sandboxed) and emulates `chrome.runtime.onInstalled`, which Electron doesn't fire.

More in [`docs/STATUS.md`](docs/STATUS.md).

</details>

## Roadmap

Phases 1–6 are built: browser, agent Spaces, setup GUI, models, packaging, extensions.
**Next: Windows support** (phase 7). See [`docs/PLAN.md`](docs/PLAN.md).

## License

[MIT](LICENSE). Use it, change it, share it.
