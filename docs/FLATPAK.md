# Mate Browser as a Flatpak: notes (not built yet)

Phase 5 ships `install.sh` (per-user, no root). These are the things a later Flatpak has to solve.
None of them block the current install.

## Base

- Use `org.electronjs.Electron2.BaseApp` with `org.freedesktop.Platform` (24.08 or newer). Bundle
  the electron-builder `linux-unpacked` dir (`npm run dist`) under `/app/matebrowser`, plus
  `zypak-wrapper` so Chromium's sandbox works inside bwrap (Flatpak forbids the setuid
  `chrome-sandbox` and user namespaces). Launch with `zypak-wrapper /app/matebrowser/matebrowser`.
- App id: `com.merlinlcb.matebrowser` (same as `build.appId`). Rename `matebrowser.desktop` and the
  icons to the app id. The icon set is in `assets/icons/` + `assets/icon.svg`.
- Wayland: `--socket=wayland --socket=fallback-x11 --device=dri`, keep `--ozone-platform-hint=auto`.

## What mate needs from the host, and how a Flatpak gets it

| Need | Today (install.sh) | In a Flatpak |
|---|---|---|
| SysMate (Python, :8760, user units) | installed next to the browser | stays **outside**: the Flatpak only talks to it over loopback HTTP (`--share=network`). A first-run page can explain how to run `install.sh --no-browser`. Don't put SysMate in the sandbox: it has to control the host (systemctl, rpm-ostree, desktop). |
| "Start SysMate" button (`systemctl --user start`) | direct | `flatpak-spawn --host` needs `--talk-name=org.freedesktop.Flatpak`, which is effectively a sandbox escape. Better: call systemd's D-Bus API (`--talk-name=org.freedesktop.systemd1` on the session bus, `StartUnit`). `sysmate.js` already re-execs via `flatpak-spawn` when it sees `/.flatpak-info`; swap that for D-Bus. |
| Control socket for `browser_*` tools | `$XDG_RUNTIME_DIR/matebrowser.sock` | Inside the sandbox `XDG_RUNTIME_DIR` is `/run/user/UID` but private. Put the socket in `$XDG_RUNTIME_DIR/app/com.merlinlcb.matebrowser/` (shared with the host by Flatpak) and have `browsertool.py` look there too (`MATEBROWSER_SOCK`). |
| Token `~/.config/matebrowser/token` | real `~/.config` | the app's config is `~/.var/app/<id>/config/matebrowser/`. Either `--persist`/`--filesystem=xdg-config/matebrowser:create` (keeps one profile shared with the non-Flatpak install) or teach `browsertool.py` the `.var/app` path. |
| Profile + data | `~/.config/matebrowser` | as above. Moving from the native install = copy the dir once. |
| Downloads | any folder | `--filesystem=xdg-download`; other folders through the file chooser portal (Electron uses it with `GTK_USE_PORTAL=1`). |
| Default browser | `xdg-settings` | handled by the desktop when the app's `.desktop` declares the MIME types; no script needed. |
| Chrome import | reads `~/.config/google-chrome` etc. and `secret-tool` | needs `--filesystem=~/.config/google-chrome:ro` (and chromium/Brave, plus their `.var/app` dirs) and the Secret portal or `--talk-name=org.freedesktop.secrets`. The import should become optional (ask once). |
| Notifications, camera/mic | Electron permission prompts | portals (`--talk-name=org.freedesktop.portal.*` is implicit); camera via `--device=all` or the Camera portal. |
| Ad-block list cache | userData | fine (in the app's data dir). |

## Things to check when it's built

- The CDP layer (`webContents.debugger`) and offscreen Spaces work unchanged inside zypak (no port
  is opened, so nothing to forward).
- Single-instance lock and `mate://` protocol: unchanged.
- `flatpak-spawn --host` in `bin/matebrowser` is for the dev launcher only; the Flatpak's command
  is the wrapped binary.
- Size: the unpacked app is ~270 MB; the BaseApp dedupes Electron's shared libs across apps.
- Updates: a Flatpak repo (or Flathub) replaces `install.sh`'s browser half; SysMate updates keep
  using `install.sh --no-browser` (it `git pull`s a clean clone).
