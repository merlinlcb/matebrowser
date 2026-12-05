#!/usr/bin/env bash
# Mate Browser + SysMate installer for one Linux user (no root, nothing layered).
#
#   ./install.sh                  install or update both (safe to run again: data is kept)
#   ./install.sh --uninstall      remove what this script installed (your data stays)
#   ./install.sh --uninstall --purge   ...and the browser profile + SysMate settings/secrets too
#
# Options:
#   --sysmate-dir DIR     where SysMate lives (default ~/sysmate)
#   --sysmate-repo URL    where to clone it from if DIR doesn't exist
#                         (default $SYSMATE_REPO or https://github.com/merlinlcb/sysmate.git)
#   --no-sysmate          browser only          --no-browser   SysMate only
#   --release [TAG]       download the prebuilt browser from GitHub releases (default: latest;
#                         checksum-verified) instead of building it. Used automatically when
#                         Node.js isn't installed.
#   --app-from DIR        install this prebuilt app dir (electron-builder linux-unpacked)
#                         instead of building it from this checkout
#   --mcp                 also enable mate-mcp (mate's tools over MCP on 127.0.0.1:8761)
#   --with-ollama         install Ollama for this user if none is found (~/.local/opt/ollama)
#   --default-browser     make Mate Browser the default web browser (uninstall restores the old one)
#   --no-start            install/enable services but don't start or restart them
#
# What it records: $XDG_DATA_HOME/matebrowser/install-manifest lists every file, link, unit and
# directory it created, so --uninstall removes exactly those and nothing of yours.
# Your data is never touched by install/update: ~/.config/matebrowser (browser profile, bookmarks,
# config.json), ~/.config/sysmate (accounts, secrets, site.json, models.json), ~/.ollama (models).
# A SysMate tree with local changes or without git is left as is (only its venv and units are set up),
# and a systemd unit without this script's marker line is yours and is never replaced.
set -euo pipefail

HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
if [ -f /.flatpak-info ]; then exec flatpak-spawn --host "$HERE/install.sh" "$@"; fi

# ------------------------------------------------------------------ options
SYSMATE_DIR="$HOME/sysmate"
SYSMATE_REPO="${SYSMATE_REPO:-https://github.com/merlinlcb/sysmate.git}"
RELEASE_REPO="${MATEBROWSER_RELEASE_REPO:-merlinlcb/matebrowser}"
DO_SYSMATE=1 DO_BROWSER=1 APP_FROM="" RELEASE="" MCP=0 WITH_OLLAMA=0 DEFAULT_BROWSER=0 START=1
UNINSTALL=0 PURGE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --sysmate-dir) SYSMATE_DIR="$(realpath -m "$2")"; shift ;;
    --sysmate-repo) SYSMATE_REPO="$2"; shift ;;
    --no-sysmate) DO_SYSMATE=0 ;;
    --no-browser) DO_BROWSER=0 ;;
    --app-from) APP_FROM="$(realpath "$2")"; shift ;;
    --release) if [ $# -gt 1 ] && [[ "$2" == v* ]]; then RELEASE="$2"; shift; else RELEASE=latest; fi ;;
    --mcp) MCP=1 ;;
    --with-ollama) WITH_OLLAMA=1 ;;
    --default-browser) DEFAULT_BROWSER=1 ;;
    --no-start) START=0 ;;
    --uninstall) UNINSTALL=1 ;;
    --purge) PURGE=1 ;;
    -h|--help) sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
CONF="${XDG_CONFIG_HOME:-$HOME/.config}"
STATE="$DATA/matebrowser"
APP="$STATE/app"
MANIFEST="$STATE/install-manifest"
BIN="$HOME/.local/bin"
UNITS="$CONF/systemd/user"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
MARK="# Installed by Mate Browser install.sh. Replaced on update; delete this line to keep your own edits."
OLLAMA_URL="${OLLAMA_URL:-https://ollama.com/download/ollama-linux-amd64.tar.zst}"

say()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
warn() { printf '\033[1;33m  ! %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[1;31mxx %s\033[0m\n' "$*" >&2; exit 1; }

record() {   # record KIND PATH [EXTRA]
  mkdir -p "$STATE"
  local line="$1 $2${3:+ $3}"
  grep -qxF -- "$line" "$MANIFEST" 2>/dev/null || printf '%s\n' "$line" >> "$MANIFEST"
}
recorded() { grep -q -- "^$1 $2\( \|$\)" "$MANIFEST" 2>/dev/null; }
sc() { "$SYSTEMCTL" --user "$@"; }

# install_file SRC DEST MODE -> writes only if different; returns 0 if it changed something
install_file() {
  local src="$1" dest="$2" mode="${3:-644}"
  if [ -f "$dest" ] && cmp -s "$src" "$dest"; then return 1; fi
  mkdir -p "$(dirname "$dest")"
  [ -e "$dest" ] || record file "$dest"
  install -m "$mode" "$src" "$dest"
  return 0
}

# link_bin NAME TARGET: ~/.local/bin/NAME -> TARGET, unless something else is already there
link_bin() {
  local name="$1" target="$2" dest="$BIN/$1"
  mkdir -p "$BIN"
  if [ -L "$dest" ] && [ "$(readlink "$dest")" = "$target" ]; then return; fi   # yours or ours already: leave it
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    if recorded link "$dest"; then ln -sfn "$target" "$dest"; return; fi
    note "keeping your own $dest"
    return
  fi
  ln -s "$target" "$dest"
  record link "$dest"
}

# ================================================================== uninstall
if [ "$UNINSTALL" = 1 ]; then
  [ -f "$MANIFEST" ] || { warn "nothing to uninstall (no $MANIFEST)"; }
  say "Uninstalling Mate Browser$( [ "$PURGE" = 1 ] && echo ' (purge)' || true)"
  if [ -f "$MANIFEST" ]; then
    # default browser first, while the desktop file still exists
    prev="$(awk '$1=="default-browser"{print $2}' "$MANIFEST" | tail -1)"
    if [ -n "$prev" ] && [ "$(xdg-settings get default-web-browser 2>/dev/null || true)" = "matebrowser.desktop" ]; then
      xdg-settings set default-web-browser "$prev" 2>/dev/null && note "default browser back to $prev" || true
    fi
    units="$(awk '$1=="unit"{print $2}' "$MANIFEST")"
    for u in $units; do
      n="$(basename "$u")"
      sc disable --now "$n" >/dev/null 2>&1 || true
      if [ -f "$u" ] && grep -qxF "$MARK" "$u"; then rm -f "$u"; note "removed unit $n"
      elif [ -f "$u" ]; then note "kept $n (you edited it: no marker line)"; fi
    done
    [ -n "$units" ] && { sc daemon-reload >/dev/null 2>&1 || true; }
    while read -r kind path extra; do
      case "$kind" in
        link) [ -L "$path" ] && rm -f "$path" ;;
        file) rm -f "$path" ;;
        dir) rm -rf "$path" ;;
        sysmate-clone)
          if [ -d "$path/.git" ] && [ -z "$(git -C "$path" status --porcelain 2>/dev/null)" ]; then
            rm -rf "$path"; note "removed $path"
          elif [ -d "$path" ]; then
            warn "kept $path: it has local changes"
          fi ;;
      esac
    done < "$MANIFEST"
    command -v update-desktop-database >/dev/null && update-desktop-database "$DATA/applications" 2>/dev/null || true
    rm -f "$MANIFEST"
  fi
  rm -rf "$APP" "$APP.new" "$APP.old" "$STATE/sysmate-req.sha"
  rmdir "$STATE" 2>/dev/null || true
  if [ "$PURGE" = 1 ]; then
    rm -rf "$CONF/matebrowser" "$HOME/.cache/matebrowser" "$CONF/sysmate" "$HOME/.cache/sysmate"
    note "removed ~/.config/matebrowser, ~/.config/sysmate and their caches (Ollama models in ~/.ollama are kept)"
  else
    note "kept your data: ~/.config/matebrowser, ~/.config/sysmate (use --purge to remove them)"
  fi
  say "Done."
  exit 0
fi

# ================================================================== install / update
NEED_RESTART=0

# ------------------------------------------------------------------ SysMate
install_sysmate() {
  say "SysMate ($SYSMATE_DIR)"
  command -v git >/dev/null || die "git is needed"
  if [ ! -e "$SYSMATE_DIR" ]; then
    note "cloning $SYSMATE_REPO"
    git clone -q "$SYSMATE_REPO" "$SYSMATE_DIR" || die "could not clone $SYSMATE_REPO (set --sysmate-repo)"
    record sysmate-clone "$SYSMATE_DIR"
    NEED_RESTART=1
  elif [ -d "$SYSMATE_DIR/.git" ]; then
    if [ -n "$(git -C "$SYSMATE_DIR" status --porcelain)" ]; then
      note "it has local changes: leaving the code as it is"
    elif git -C "$SYSMATE_DIR" rev-parse -q --verify '@{u}' >/dev/null 2>&1; then
      before="$(git -C "$SYSMATE_DIR" rev-parse HEAD)"
      if git -C "$SYSMATE_DIR" pull -q --ff-only; then
        after="$(git -C "$SYSMATE_DIR" rev-parse HEAD)"
        if [ "$before" != "$after" ]; then note "updated ${before:0:7} -> ${after:0:7}"; NEED_RESTART=1
        else note "code is up to date"; fi
      else
        warn "git pull failed (offline?): keeping the current code"
      fi
    else
      note "no upstream branch: leaving the code as it is"
    fi
  else
    note "not a git checkout: leaving the code as it is"
  fi
  [ -f "$SYSMATE_DIR/app.py" ] && [ -f "$SYSMATE_DIR/requirements.txt" ] || die "$SYSMATE_DIR doesn't look like SysMate (no app.py/requirements.txt)"

  # uv (installs per user into ~/.local/bin)
  UV="$(command -v uv || true)"
  [ -n "$UV" ] || [ ! -x "$HOME/.local/bin/uv" ] || UV="$HOME/.local/bin/uv"
  if [ -z "$UV" ]; then
    note "installing uv (Astral's official installer, into ~/.local/bin)"
    curl -LsSf https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh >/dev/null || die "could not install uv"
    UV="$HOME/.local/bin/uv"
    record file "$HOME/.local/bin/uv"; record file "$HOME/.local/bin/uvx"
  fi

  # venv
  if [ ! -x "$SYSMATE_DIR/.venv/bin/python" ]; then
    note "creating the Python venv"
    "$UV" venv -q --python 3.13 "$SYSMATE_DIR/.venv"
    recorded sysmate-clone "$SYSMATE_DIR" || record dir "$SYSMATE_DIR/.venv"
  fi
  sha="$( (sha256sum "$SYSMATE_DIR/requirements.txt"; "$SYSMATE_DIR/.venv/bin/python" -V) | sha256sum | cut -c1-16)"
  if [ "$(cat "$STATE/sysmate-req.sha" 2>/dev/null)" != "$sha" ]; then
    note "installing Python packages"
    local vpy="$SYSMATE_DIR/.venv/bin/python" before after
    before="$("$UV" pip freeze --python "$vpy" 2>/dev/null | sha256sum)"
    "$UV" pip install -q --python "$vpy" -r "$SYSMATE_DIR/requirements.txt"
    after="$("$UV" pip freeze --python "$vpy" 2>/dev/null | sha256sum)"
    mkdir -p "$STATE"; echo "$sha" > "$STATE/sysmate-req.sha"
    if [ "$before" != "$after" ]; then NEED_RESTART=1; else note "(no package changed)"; fi
  else
    note "Python packages are up to date"
  fi
  (cd "$SYSMATE_DIR" && HOME="$HOME" .venv/bin/python -c "import app, tools, mate_setup, mate_router, mcp_server" ) \
    || die "SysMate doesn't import with its venv (see the error above)"

  # user units
  mkdir -p "$UNITS"
  local changed_units=0 tmp
  tmp="$(mktemp)"
  for tpl in "$SYSMATE_DIR"/units/*.in; do
    local name dest
    name="$(basename "$tpl" .in)"; dest="$UNITS/$name"
    { echo "$MARK"; sed "s|@SYSMATE_DIR@|$SYSMATE_DIR|g" "$tpl"; } > "$tmp"
    if [ ! -e "$dest" ]; then
      install -m 644 "$tmp" "$dest"; record unit "$dest"; changed_units=1; note "unit $name: installed"
    elif grep -qxF "$MARK" "$dest"; then
      record unit "$dest"
      if ! cmp -s "$tmp" "$dest"; then install -m 644 "$tmp" "$dest"; changed_units=1; note "unit $name: updated"; fi
    else
      note "unit $name: keeping yours (no installer marker)"
    fi
  done
  rm -f "$tmp"
  [ "$changed_units" = 1 ] && NEED_RESTART=1
  sc daemon-reload || warn "systemctl --user daemon-reload failed"
  local want="sysmate.service mate-router.service mate-reminders.timer"
  [ "$MCP" = 1 ] && want="$want mate-mcp.service"
  sc enable $want >/dev/null 2>&1 || warn "could not enable $want"
  if [ "$START" = 1 ]; then
    for u in $want; do
      if [ "$NEED_RESTART" = 1 ] && sc is-active -q "$u"; then sc restart "$u" && note "restarted $u"
      elif ! sc is-active -q "$u"; then sc start "$u" && note "started $u" || warn "could not start $u"; fi
    done
  fi

  for c in mate mate-browser mate-setup sysmate; do
    [ -x "$SYSMATE_DIR/$c" ] && link_bin "$c" "$SYSMATE_DIR/$c"
  done
}

# ------------------------------------------------------------------ Ollama (optional)
install_ollama() {
  say "Ollama"
  if command -v ollama >/dev/null || [ -x "$HOME/.local/opt/ollama/bin/ollama" ] || [ -e "$UNITS/ollama.service" ]; then
    note "already installed: leaving it alone"
    return
  fi
  note "downloading $OLLAMA_URL"
  local dir="$HOME/.local/opt/ollama" tmp
  tmp="$(mktemp -d)"
  curl -fL --progress-bar "$OLLAMA_URL" -o "$tmp/ollama.tar" || die "Ollama download failed"
  mkdir -p "$dir"
  tar -xf "$tmp/ollama.tar" -C "$dir" || die "could not unpack Ollama"
  rm -rf "$tmp"
  record dir "$dir"
  { echo "$MARK"; cat <<EOF
[Unit]
Description=Ollama (installed by Mate Browser for mate)

[Service]
ExecStart=$dir/bin/ollama serve
Restart=on-failure
Environment=OLLAMA_HOST=127.0.0.1:11434
Environment=PATH=/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
EOF
  } > "$UNITS/ollama.service"
  record unit "$UNITS/ollama.service"
  sc daemon-reload || true
  if [ "$START" = 1 ]; then sc enable --now ollama.service >/dev/null 2>&1 || warn "could not start ollama.service"
  else sc enable ollama.service >/dev/null 2>&1 || true; fi
  note "Ollama installed (models go to ~/.ollama; pick one at mate://welcome)"
}

# ------------------------------------------------------------------ browser
RELEASE_TMP=""
# Download + verify a release build into $RELEASE_TMP (unpacked: $RELEASE_TMP/matebrowser-linux-x64).
fetch_release() {
  local tag="$1" base name="matebrowser-linux-x64.tar.gz"
  [ "$(uname -m)" = x86_64 ] || die "no prebuilt Mate Browser for $(uname -m): install Node.js and run this again to build it"
  command -v curl >/dev/null || die "curl is needed to download the release"
  if [ "$tag" = latest ]; then base="https://github.com/$RELEASE_REPO/releases/latest/download"
  else base="https://github.com/$RELEASE_REPO/releases/download/$tag"; fi
  mkdir -p "$STATE"
  rm -rf "$STATE"/.release.*            # leftovers from an interrupted run
  RELEASE_TMP="$(mktemp -d "$STATE/.release.XXXXXX")"
  note "downloading Mate Browser ($tag) from github.com/$RELEASE_REPO"
  curl -fsSL --retry 3 -o "$RELEASE_TMP/$name" "$base/$name" || die "download failed: $base/$name"
  curl -fsSL --retry 3 -o "$RELEASE_TMP/SHA256SUMS" "$base/SHA256SUMS" || die "download failed: $base/SHA256SUMS"
  (cd "$RELEASE_TMP" && grep " $name\$" SHA256SUMS | sha256sum -c --quiet -) >/dev/null 2>&1 \
    || die "the download doesn't match its published checksum"
  tar xzf "$RELEASE_TMP/$name" -C "$RELEASE_TMP" || die "could not unpack $name"
}

install_browser() {
  say "Mate Browser"
  local src="$APP_FROM"
  if [ -z "$src" ] && [ -z "$RELEASE" ]; then
    if ! command -v npm >/dev/null; then
      NODE_BIN="$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | sort -V | tail -1 || true)"
      [ -n "$NODE_BIN" ] && export PATH="$NODE_BIN:$PATH"
    fi
    if ! command -v npm >/dev/null; then
      note "Node.js isn't installed: using the prebuilt release instead of building"
      RELEASE=latest
    fi
  fi
  if [ -z "$src" ] && [ -n "$RELEASE" ]; then
    fetch_release "$RELEASE"
    src="$RELEASE_TMP/matebrowser-linux-x64"
  elif [ -z "$src" ]; then
    note "building (npm + electron-builder)"
    (cd "$HERE" && { [ -d node_modules/electron-builder ] || npm ci --no-audit --no-fund >/dev/null; } \
      && npx --no-install electron-builder --linux dir >/dev/null) || die "build failed (run: npm run dist)"
    src="$HERE/dist/linux-unpacked"
  fi
  [ -x "$src/matebrowser" ] && [ -f "$src/resources/app.asar" ] || die "$src is not a Mate Browser build"

  if [ -d "$APP" ] && cmp -s "$src/resources/app.asar" "$APP/resources/app.asar" && cmp -s "$src/matebrowser" "$APP/matebrowser"; then
    note "app is up to date"
  else
    pgrep -u "$(id -u)" -f "^$APP/matebrowser" >/dev/null 2>&1 && warn "Mate Browser is running: restart it to use the new version"
    rm -rf "$APP.new" "$APP.old"
    mkdir -p "$STATE"
    cp -a "$src" "$APP.new"
    [ -d "$APP" ] && mv "$APP" "$APP.old"
    mv "$APP.new" "$APP"
    rm -rf "$APP.old"
    note "app installed in $APP ($(du -sh "$APP" | cut -f1))"
  fi
  [ -n "$RELEASE_TMP" ] && rm -rf "$RELEASE_TMP"

  local tmp; tmp="$(mktemp)"
  cat > "$tmp" <<EOF
#!/bin/sh
# Mate Browser launcher (installed by install.sh). Runs on the host when started from a Flatpak.
if [ -f /.flatpak-info ]; then exec flatpak-spawn --host "\$0" "\$@"; fi
exec "$APP/matebrowser" --ozone-platform-hint=auto --enable-features=WaylandWindowDecorations "\$@"
EOF
  install_file "$tmp" "$BIN/matebrowser" 755 && note "launcher: $BIN/matebrowser" || true
  sed "s|@EXEC@|$BIN/matebrowser|" "$HERE/assets/matebrowser.desktop.in" > "$tmp"
  # the dev install-dev.sh wrote the same file pointing at a checkout: take it over
  if install_file "$tmp" "$DATA/applications/matebrowser.desktop" 644; then
    record file "$DATA/applications/matebrowser.desktop"; note "menu entry: $DATA/applications/matebrowser.desktop"
  fi
  rm -f "$tmp"
  for png in "$HERE"/assets/icons/*.png; do
    local size; size="$(basename "$png" .png)"
    install_file "$png" "$DATA/icons/hicolor/$size/apps/matebrowser.png" 644 || true
    record file "$DATA/icons/hicolor/$size/apps/matebrowser.png"
  done
  install_file "$HERE/assets/icon.svg" "$DATA/icons/hicolor/scalable/apps/matebrowser.svg" 644 || true
  record file "$DATA/icons/hicolor/scalable/apps/matebrowser.svg"
  command -v update-desktop-database >/dev/null && update-desktop-database "$DATA/applications" 2>/dev/null || true
  command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -q -t "$DATA/icons/hicolor" 2>/dev/null || true

  if [ "$DEFAULT_BROWSER" = 1 ]; then
    local cur; cur="$(xdg-settings get default-web-browser 2>/dev/null || true)"
    if [ "$cur" != "matebrowser.desktop" ]; then
      [ -n "$cur" ] && record default-browser "$cur"
      xdg-settings set default-web-browser matebrowser.desktop && note "Mate Browser is now the default browser (was: ${cur:-none})" \
        || warn "could not set the default browser"
    else
      note "already the default browser"
    fi
  fi
}

mkdir -p "$STATE"
[ "$DO_SYSMATE" = 1 ] && install_sysmate
[ "$WITH_OLLAMA" = 1 ] && install_ollama
[ "$DO_BROWSER" = 1 ] && install_browser
case ":$PATH:" in *":$BIN:"*) ;; *) warn "$BIN is not on your PATH: add it to run matebrowser/mate from a terminal" ;; esac
say "Done. Start Mate Browser from the app menu or run: matebrowser"
