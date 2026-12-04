#!/usr/bin/env bash
# Stub for `systemctl --user ...` in the phase 4 tests (SYSMATE_SYSTEMCTL). Keeps unit state in
# $STUB_DIR/<unit>.{active,enabled} and logs every call to $STUB_DIR/calls. Never touches systemd.
set -u
dir="${STUB_DIR:?}"
[ "${1:-}" = "--user" ] && shift
echo "$*" >>"$dir/calls"
cmd="${1:-}"; shift || true
case "$cmd" in
  show)
    unit="$1"
    known=0; for u in ${STUB_UNITS:-mate-router.service}; do [ "$u" = "$unit" ] && known=1; done
    if [ $known = 1 ]; then echo "LoadState=loaded"; else echo "LoadState=not-found"; fi
    if [ -e "$dir/$unit.active" ]; then echo "ActiveState=active"; else echo "ActiveState=inactive"; fi
    if [ -e "$dir/$unit.enabled" ]; then echo "UnitFileState=enabled"; else echo "UnitFileState=disabled"; fi ;;
  enable)  [ "$1" = "--now" ] && { shift; touch "$dir/$1.active"; }; touch "$dir/$1.enabled" ;;
  disable) [ "$1" = "--now" ] && { shift; rm -f "$dir/$1.active"; }; rm -f "$dir/$1.enabled" ;;
  start|restart) touch "$dir/$1.active" ;;
  stop) rm -f "$dir/$1.active" ;;
  *) echo "stub: unsupported $cmd" >&2; exit 1 ;;
esac
