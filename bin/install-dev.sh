#!/usr/bin/env bash
# Install a .desktop entry + icon that point at this checkout (dev use; phase 5 does the real install).
set -euo pipefail
HERE="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
mkdir -p "$DATA/applications" "$DATA/icons/hicolor/256x256/apps" "$DATA/icons/hicolor/scalable/apps"
cp "$HERE/src/renderer/icon.png" "$DATA/icons/hicolor/256x256/apps/matebrowser.png"
cp "$HERE/assets/icon.svg" "$DATA/icons/hicolor/scalable/apps/matebrowser.svg"
sed "s|@EXEC@|$HERE/bin/matebrowser|" "$HERE/assets/matebrowser.desktop.in" > "$DATA/applications/matebrowser.desktop"
update-desktop-database "$DATA/applications" 2>/dev/null || true
echo "Installed $DATA/applications/matebrowser.desktop"
