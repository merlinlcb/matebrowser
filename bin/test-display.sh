# Sourced by the test launchers. Tests never put a window on the desktop or take focus:
#  - with `cage` installed (Bazzite has it), Electron runs inside a private headless Wayland
#    compositor (WLR_BACKENDS=headless): everything works, page dialogs included, nothing shows;
#  - otherwise Chromium's own headless backend (page alert()/confirm() crash Electron there, so the
#    agent test needs cage).
# The desktop session's WAYLAND_DISPLAY/DISPLAY are removed either way, so nothing can reach it.
# SHOW=1 runs visibly on the desktop instead (debugging only).
if [ -n "${SHOW:-}" ]; then
  TEST_RUN=()
  TEST_DISPLAY=(--ozone-platform-hint=auto)
elif command -v cage >/dev/null 2>&1; then
  TEST_RUN=(env -u WAYLAND_DISPLAY -u DISPLAY WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1 cage --)
  TEST_DISPLAY=(--ozone-platform=wayland)
else
  TEST_RUN=(env -u WAYLAND_DISPLAY -u DISPLAY)
  TEST_DISPLAY=(--ozone-platform=headless --disable-gpu --ozone-override-screen-size=1600,1000)
fi
