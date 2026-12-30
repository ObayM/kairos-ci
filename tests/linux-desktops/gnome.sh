#!/usr/bin/env bash
# Runs real headless GNOME Shell with our extension and verifies single-window capture,
# occlusion, XWayland SSD stripping, authorization, pointer, and 1080p/4K latency.
set -euo pipefail

export XDG_RUNTIME_DIR=/tmp/xdg
export XDG_DATA_HOME=/tmp/data
export XDG_CONFIG_HOME=/tmp/config
export XDG_CACHE_HOME=/tmp/cache
mkdir -m 700 -p "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"

[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ] || exec dbus-run-session -- bash "$0" "$@"

REPO=$(cd "$(dirname "$0")/../.." && pwd)
TEST_BIN="${1:-/kairosd-test}"

# Run the test binary under the name "kairosd" so /proc/<pid>/exe matches production.
cp "$TEST_BIN" /tmp/kairosd
chmod +x /tmp/kairosd

gnome-shell --version

EXT_DIR="$XDG_DATA_HOME/gnome-shell/extensions/kairos-focus@obayy.dev"
mkdir -p "$EXT_DIR"
cp "$REPO/packaging/gnome-extension/modern/extension.js" "$EXT_DIR/extension.js"
cp "$REPO/packaging/gnome-extension/modern/metadata.json" "$EXT_DIR/metadata.json"

gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['kairos-focus@obayy.dev']"
gsettings set org.gnome.shell disable-extension-version-validation true 2>/dev/null || true
gsettings set org.gnome.shell welcome-dialog-last-shown-version '99.0' 2>/dev/null || true
gsettings set org.gnome.desktop.interface enable-animations false 2>/dev/null || true
gsettings set org.gnome.mutter experimental-features "['scale-monitor-framebuffer']" 2>/dev/null || true

export LIBGL_ALWAYS_SOFTWARE=1
export GALLIUM_DRIVER=llvmpipe
export MUTTER_DEBUG_DUMMY_MODE_SPECS="3840x2160@60.0"

gnome-shell --headless --wayland --virtual-monitor 3840x2160 >/tmp/gnome-shell.log 2>&1 &
SHELL_PID=$!
trap 'status=$?; if [ "$status" -ne 0 ]; then echo "=== gnome-extensions info ==="; gnome-extensions info kairos-focus@obayy.dev 2>&1 || true; echo "=== gnome-shell.log ==="; tail -80 /tmp/gnome-shell.log; fi; kill "$SHELL_PID" 2>/dev/null || true' EXIT

wait_for() {
  for _ in $(seq 150); do
    "$@" >/dev/null 2>&1 && return 0
    sleep 0.2
  done
  return 1
}

has_extension() {
  dbus-send --session --print-reply --dest=org.gnome.Shell /dev/obayy/Kairos \
    org.freedesktop.DBus.Introspectable.Introspect | grep -q 'CaptureWindow'
}

wait_for has_extension || { echo "extension did not come up on D-Bus"; exit 1; }

# GNOME Shell starts in the Activities overview, where new windows stay unfocused until overview closes.
dbus-send --session --print-reply --dest=org.gnome.Shell /org/gnome/Shell \
  org.freedesktop.DBus.Properties.Set string:org.gnome.Shell string:OverviewActive variant:boolean:false >/dev/null 2>&1 || true
sleep 0.5

WAYLAND_DISPLAY=$(ls "$XDG_RUNTIME_DIR" | grep -E '^wayland-[0-9]+$' | head -n 1)
export WAYLAND_DISPLAY
export XDG_SESSION_TYPE=wayland
export XDG_CURRENT_DESKTOP=GNOME
if [ -S /tmp/.X11-unix/X0 ]; then
  export DISPLAY=:0
else
  X_SOCK=$(ls /tmp/.X11-unix 2>/dev/null | grep -E '^X[0-9]+$' | head -n 1 || true)
  [ -n "$X_SOCK" ] && export DISPLAY=":${X_SOCK#X}"
fi
XAUTH=$(ls "$XDG_RUNTIME_DIR"/.mutter-Xwaylandauth.* 2>/dev/null | head -n 1 || true)
[ -n "$XAUTH" ] && export XAUTHORITY="$XAUTH"
echo "session ready: WAYLAND_DISPLAY=$WAYLAND_DISPLAY DISPLAY=${DISPLAY:-none} XAUTHORITY=${XAUTHORITY:-none}"

# Verify old-extension compat test first (needs its own session bus).
dbus-run-session -- /tmp/kairosd --ignored --test-threads=1 --nocapture \
  platform::linux::desktop_tests::dbus_gnome_old_extension_keeps_focus_and_flags_relogin

# Run full real GNOME Shell capture test (covered Wayland, XWayland SSD, security, pointer, 1080p/4K, fractional scale).
KAIROS_GNOME_WINDOW="$REPO/tests/linux-desktops/gnome-window.py" \
  /tmp/kairosd --ignored --test-threads=1 --nocapture \
  platform::linux::desktop_tests::gnome_frames_captures_only_the_focused_window

# Verify both modern and legacy extensions still pass the gjs focus harness.
for variant in modern legacy; do
  dbus-run-session -- bash -euo pipefail -c '
    sleep 600 & a=$!
    sleep 600 & b=$!
    gjs "'"$REPO"'/tests/linux-desktops/gnome-shell-harness.js" "'"$variant"'" "$a,$b" &
    h=$!
    trap "kill $h $a $b 2>/dev/null || true" EXIT
    for _ in $(seq 50); do
      dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus \
        org.freedesktop.DBus.NameHasOwner string:org.gnome.Shell 2>/dev/null | grep -q "boolean true" && break
      sleep 0.2
    done
    KAIROS_EXPECT_PIDS="$a,$b" /tmp/kairosd --ignored --test-threads=1 --nocapture \
      platform::linux::desktop_tests::dbus_gnome_extension_focus
  '
done
