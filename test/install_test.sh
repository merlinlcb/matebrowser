#!/usr/bin/env bash
# Phase 5: install.sh end to end as a FRESH USER (throwaway HOME, clean PATH without uv/node,
# stub systemctl + xdg-settings), then: the installed SysMate answers HTTP, the installed browser
# starts and answers its control socket, a reinstall keeps every byte of user data, updates pull
# new SysMate commits, a dirty tree / hand-edited unit is left alone, --default-browser, Ollama
# install from a (fake) tarball, uninstall (data kept) and --purge.
#   bin/matebrowser-install-test        (needs `npm run dist` first: uses dist/linux-unpacked)
set -uo pipefail
REPO="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
SYSMATE_SRC="${SYSMATE_SRC:-$HOME/sysmate}"
T="$HOME/.cache/matebrowser-dev/install-test"     # under $HOME: the Flatpak's /tmp isn't the host's
REAL_HOME="$HOME"
rm -rf "$T"; mkdir -p "$T/home" "$T/stub"
PASS=0 FAIL=0
check() { if eval "$2"; then PASS=$((PASS+1)); echo "PASS $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; fi; }
H="$T/home"

# ---- stubs
cat > "$T/stub/systemctl" <<EOF
#!/bin/sh
echo "\$*" >> "$T/systemctl.log"
[ "\$1" = --user ] && shift
case "\$1" in
  is-active) n="\$2"; [ "\$n" = -q ] && n="\$3"; grep -qxF "\$n" "$T/active" 2>/dev/null ;;
  start|restart) echo "\$2" >> "$T/active" ;;
  *) exit 0 ;;
esac
EOF
cat > "$T/stub/xdg-settings" <<EOF
#!/bin/sh
f="$T/default-browser"
case "\$1" in get) cat "\$f" 2>/dev/null || echo firefox.desktop ;; set) echo "\$3" > "\$f" ;; esac
EOF
chmod +x "$T/stub/"*
git clone -q --bare "$SYSMATE_SRC" "$T/sysmate.git"

run_install() {   # run_install ARGS... (as the fresh user)
  env -i HOME="$H" USER="$USER" LOGNAME="$USER" PATH="$T/stub:/usr/bin:/bin" SYSTEMCTL="$T/stub/systemctl" \
    UV_CACHE_DIR="$REAL_HOME/.cache/uv" LANG=C.UTF-8 \
    "$REPO/install.sh" --sysmate-repo "file://$T/sysmate.git" --app-from "$REPO/dist/linux-unpacked" "$@"
}

echo "== fresh install"
run_install --default-browser > "$T/install1.log" 2>&1; rc=$?
check "install exits 0" "[ $rc = 0 ]" || tail -30 "$T/install1.log"
U="$H/.config/systemd/user"
check "uv installed for the user" "[ -x $H/.local/bin/uv ]"
check "SysMate cloned" "[ -d $H/sysmate/.git ] && [ -f $H/sysmate/app.py ]"
check "venv works" "(cd $H/sysmate && HOME=$H .venv/bin/python -c 'import app, tools, mate_router, mcp_server')"
check "no secrets/backup files came along" "[ ! -e $H/sysmate/n8n ] && ! ls $H/sysmate | grep -q 'bak\|\.db$'"
check "units written with the clone path + marker" "grep -q 'ExecStart=$H/sysmate/.venv/bin/python $H/sysmate/app.py' $U/sysmate.service && grep -q 'Installed by Mate Browser' $U/mate-router.service && [ -f $U/mate-reminders.timer ]"
check "enabled sysmate, router, timer (not mcp)" "grep -q 'enable sysmate.service mate-router.service mate-reminders.timer\$' $T/systemctl.log"
check "started them" "grep -q 'start sysmate.service' $T/systemctl.log && grep -q 'start mate-router.service' $T/systemctl.log"
check "CLI links" "[ \"\$(readlink $H/.local/bin/mate)\" = $H/sysmate/mate ] && [ -L $H/.local/bin/mate-setup ] && [ -L $H/.local/bin/mate-browser ] && [ -L $H/.local/bin/sysmate ]"
check "app installed" "[ -x $H/.local/share/matebrowser/app/matebrowser ] && [ -f $H/.local/share/matebrowser/app/resources/app.asar ]"
check "launcher" "[ -x $H/.local/bin/matebrowser ] && grep -q '$H/.local/share/matebrowser/app/matebrowser' $H/.local/bin/matebrowser"
check "desktop entry points at the launcher" "grep -qx 'Exec=$H/.local/bin/matebrowser %U' $H/.local/share/applications/matebrowser.desktop"
check "icons" "[ -f $H/.local/share/icons/hicolor/256x256/apps/matebrowser.png ] && [ -f $H/.local/share/icons/hicolor/scalable/apps/matebrowser.svg ]"
check "default browser set, old one remembered" "[ \"\$(cat $T/default-browser)\" = matebrowser.desktop ] && grep -qx 'default-browser firefox.desktop' $H/.local/share/matebrowser/install-manifest"

echo "== the installed SysMate runs (fresh config: no site.json, no accounts)"
SPORT=8781
cd "$H/sysmate"
env -i HOME="$H" PATH=/usr/bin:/bin SYSMATE_PORT=$SPORT "$H/sysmate/.venv/bin/python" "$H/sysmate/app.py" > "$T/sysmate.log" 2>&1 &
SPID=$!
cd "$REPO"
trap 'kill $SPID ${BPID:-} 2>/dev/null' EXIT
for _ in $(seq 60); do curl -sf -m 2 http://127.0.0.1:$SPORT/api/state > "$T/state.json" 2>/dev/null && break; sleep 0.5; done
check "GET /api/state answers" "python3 -c 'import json,sys; d=json.load(open(\"$T/state.json\")); assert \"model\" in d' 2>/dev/null"
curl -sf -m 5 http://127.0.0.1:$SPORT/api/setup/status > "$T/setup.json" 2>/dev/null
check "setup API: no default Nextcloud address on a fresh user" "python3 -c 'import json; d=json.load(open(\"$T/setup.json\")); assert d[\"calendar\"][\"default_url\"]==\"\"' 2>/dev/null"
check "homelab tool says not configured" "(cd $H/sysmate && HOME=$H .venv/bin/python -c 'import tools
try: tools.REGISTRY[\"homelab_report\"].build({}); raise SystemExit(1)
except tools.ToolError as e: assert \"not configured\" in str(e) or \"no homelab\" in str(e)')"
check "reminder sync is a quiet no-op" "(cd $H/sysmate && HOME=$H .venv/bin/python caltool.py sync | grep -q 'nothing to do')"
kill $SPID 2>/dev/null; wait $SPID 2>/dev/null
check "test SysMate stopped" "! curl -sf -m 1 http://127.0.0.1:$SPORT/api/state >/dev/null 2>&1"

echo "== the installed browser starts (headless) and answers its control socket"
SOCK="$T/mb.sock"
env HOME="$H" MATEBROWSER_SOCK="$SOCK" MATEBROWSER_NO_WELCOME=1 "$H/.local/bin/matebrowser" --ozone-platform=headless > "$T/browser.log" 2>&1 &
BPID=$!
for _ in $(seq 60); do [ -S "$SOCK" ] && [ -f "$H/.config/matebrowser/token" ] && break; sleep 0.5; done
PONG="$(python3 - "$SOCK" "$H/.config/matebrowser/token" <<'EOF' 2>&1
import json, socket, sys
s = socket.socket(socket.AF_UNIX); s.settimeout(10); s.connect(sys.argv[1])
s.sendall((json.dumps({"token": open(sys.argv[2]).read().strip(), "method": "ping", "params": {}}) + "\n").encode())
buf = b""
while not buf.endswith(b"\n"):
    buf += s.recv(65536)
print(buf.decode().strip())
EOF
)"
check "ping over the control socket" "echo '$PONG' | grep -q '\"ok\":true'"
check "socket is mode 600" "[ \"\$(stat -c %a $SOCK)\" = 600 ]"
check "profile in ~/.config/matebrowser" "[ -f $H/.config/matebrowser/config.json ]"
kill $BPID 2>/dev/null; wait $BPID 2>/dev/null
pkill -u "$(id -u)" -f "^$H/.local/share/matebrowser/app/[m]atebrowser" 2>/dev/null; sleep 1

echo "== reinstall over it keeps data"
mkdir -p "$H/.config/sysmate/mail"
echo '{"owner":"Test","timezone":"UTC"}' > "$H/.config/sysmate/site.json"
echo '{"accounts":[{"name":"x"}]}' > "$H/.config/sysmate/mail/accounts.json"
python3 - "$H/.config/matebrowser/config.json" <<'EOF'
import json, sys; p = sys.argv[1]; d = json.load(open(p)); d["search"]["engine"] = "brave"; json.dump(d, open(p, "w"), indent=2)
EOF
echo '{"items":[{"id":"1","url":"https://example.com/","title":"keep me","added":1}]}' > "$H/.config/matebrowser/bookmarks.json"
(cd "$H" && find .config/matebrowser .config/sysmate -type f -print0 | sort -z | xargs -0 sha256sum) > "$T/data-before"
stat -c %Y "$U/sysmate.service" > "$T/unit-mtime"
: > "$T/systemctl.log"
run_install > "$T/install2.log" 2>&1; rc=$?
check "reinstall exits 0" "[ $rc = 0 ]" || tail -30 "$T/install2.log"
(cd "$H" && find .config/matebrowser .config/sysmate -type f -print0 | sort -z | xargs -0 sha256sum) > "$T/data-after"
check "all user data byte-identical" "cmp -s $T/data-before $T/data-after"
check "nothing re-copied or rewritten" "grep -q 'app is up to date' $T/install2.log && grep -q 'Python packages are up to date' $T/install2.log && [ \"\$(stat -c %Y $U/sysmate.service)\" = \"\$(cat $T/unit-mtime)\" ]"
check "no restart when nothing changed" "! grep -q restart $T/systemctl.log"
check "manifest has no duplicates" "[ \"\$(sort $H/.local/share/matebrowser/install-manifest | uniq -d | wc -l)\" = 0 ]"

echo "== update: a new SysMate commit is pulled and services restart"
git clone -q "$T/sysmate.git" "$T/work" && (cd "$T/work" && echo "# update test" >> README.md && git -c user.name=t -c user.email=t@t commit -qam "update test" && git push -q origin HEAD)
: > "$T/systemctl.log"
run_install > "$T/install3.log" 2>&1
check "pulled the update" "grep -q 'updated ' $T/install3.log && tail -1 $H/sysmate/README.md | grep -q 'update test'"
check "restarted running services" "grep -q 'restart sysmate.service' $T/systemctl.log"

echo "== local changes and hand-edited units are left alone"
echo "# my local edit" >> "$H/sysmate/agent.py"
sed -i '/Installed by Mate Browser/d; s/^Description=.*/Description=my own router unit/' "$U/mate-router.service"
cp "$U/mate-router.service" "$T/router-mine"
(cd "$T/work" && echo "# second" >> README.md && git -c user.name=t -c user.email=t@t commit -qam second && git push -q origin HEAD)
run_install > "$T/install4.log" 2>&1
check "dirty tree not pulled" "grep -q 'local changes' $T/install4.log && ! tail -1 $H/sysmate/README.md | grep -q second && tail -1 $H/sysmate/agent.py | grep -q 'my local edit'"
check "hand-edited unit kept" "cmp -s $T/router-mine $U/mate-router.service && grep -q 'mate-router.service: keeping yours' $T/install4.log"
(cd "$H/sysmate" && git checkout -q agent.py)

echo "== --with-ollama installs a user Ollama when none exists (fake tarball)"
mkdir -p "$T/fakeollama/bin" && printf '#!/bin/sh\necho fake ollama\n' > "$T/fakeollama/bin/ollama" && chmod +x "$T/fakeollama/bin/ollama"
tar -C "$T/fakeollama" --zstd -cf "$T/ollama.tar.zst" bin
: > "$T/systemctl.log"
OLLAMA_URL="file://$T/ollama.tar.zst" run_install --no-browser --with-ollama > "$T/install5.log" 2>&1
check "ollama unpacked + unit + enabled" "[ -x $H/.local/opt/ollama/bin/ollama ] && grep -q 'ExecStart=$H/.local/opt/ollama/bin/ollama serve' $U/ollama.service && grep -q 'enable --now ollama.service' $T/systemctl.log"

echo "== uninstall keeps data"
: > "$T/systemctl.log"
(cd "$H" && find .config/matebrowser .config/sysmate -type f -print0 | sort -z | xargs -0 sha256sum) > "$T/data-before"
env -i HOME="$H" PATH="$T/stub:/usr/bin:/bin" SYSTEMCTL="$T/stub/systemctl" "$REPO/install.sh" --uninstall > "$T/uninstall.log" 2>&1; rc=$?
check "uninstall exits 0" "[ $rc = 0 ]" || tail -20 "$T/uninstall.log"
check "app, launcher, desktop entry, icons, links gone" "[ ! -e $H/.local/share/matebrowser ] && [ ! -e $H/.local/bin/matebrowser ] && [ ! -e $H/.local/share/applications/matebrowser.desktop ] && [ ! -e $H/.local/share/icons/hicolor/256x256/apps/matebrowser.png ] && [ ! -L $H/.local/bin/mate ]"
check "managed units disabled + removed, hand-edited one kept" "grep -q 'disable --now sysmate.service' $T/systemctl.log && [ ! -e $U/sysmate.service ] && [ ! -e $U/ollama.service ] && [ -e $U/mate-router.service ]"
check "cloned SysMate + Ollama removed" "[ ! -e $H/sysmate ] && [ ! -e $H/.local/opt/ollama ]"
check "default browser restored" "[ \"\$(cat $T/default-browser)\" = firefox.desktop ]"
(cd "$H" && find .config/matebrowser .config/sysmate -type f -print0 | sort -z | xargs -0 sha256sum) > "$T/data-after"
check "user data still there, unchanged" "cmp -s $T/data-before $T/data-after"

echo "== install again, then --purge"
run_install > "$T/install6.log" 2>&1
check "reinstall after uninstall works" "[ -x $H/.local/bin/matebrowser ] && [ -d $H/sysmate/.git ]"
env -i HOME="$H" PATH="$T/stub:/usr/bin:/bin" SYSTEMCTL="$T/stub/systemctl" "$REPO/install.sh" --uninstall --purge > "$T/purge.log" 2>&1
check "purge removes the profile and SysMate settings" "[ ! -e $H/.config/matebrowser ] && [ ! -e $H/.config/sysmate ] && [ ! -e $H/sysmate ]"

echo
echo "$PASS/$((PASS+FAIL)) passed  (logs: $T)"
[ "$FAIL" = 0 ]
