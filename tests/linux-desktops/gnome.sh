#!/usr/bin/env bash
# Runs real headless GNOME Shell with our extension across GNOME 40..52 and verifies:
# 1. Extension loads cleanly with no shell error
# 2. Focus tracking (Get, GetWindow, Changed) works on real windows
# 3. Gate file lifecycle, pointer, and capture (covered Wayland, XWayland SSD, concurrency, fractional scale)
# 4. Focus tracking still works when capture.js is deliberately broken at load time
set -euo pipefail

REPO=$(cd "$(dirname "$0")/../.." && pwd)
TEST_BIN="${1:-/kairosd-test}"
PHASE="${2:-all}"

if [ "$PHASE" = "all" ]; then
  VERSION=$(gnome-shell --version)
  echo "=== $VERSION ==="
  MAJOR=$(echo "$VERSION" | awk '{print $NF}' | cut -d. -f1)
  if [ "$MAJOR" -ge 45 ]; then
    VARIANT=modern
  else
    VARIANT=legacy
  fi
  echo "selected variant: $VARIANT (major=$MAJOR)"

  # Run the test binary under the name "kairosd" so /proc/<pid>/exe matches production.
  cp "$TEST_BIN" /tmp/kairosd
  chmod +x /tmp/kairosd

  echo "--- phase 1: full real GNOME Shell test ---"
  bash "$0" /tmp/kairosd normal "$VARIANT" "$MAJOR"

  echo "--- phase 2: broken capture.js isolation test ---"
  bash "$0" /tmp/kairosd broken "$VARIANT" "$MAJOR"

  echo "--- phase 3: deterministic gjs concurrency + old-extension compat + harness ---"
  dbus-run-session -- gjs "$REPO/tests/linux-desktops/gnome-capture-unit.js" "$VARIANT"
  dbus-run-session -- /tmp/kairosd --ignored --test-threads=1 --nocapture \
    platform::linux::desktop_tests::dbus_gnome_old_extension_keeps_focus_and_flags_relogin
  dbus-run-session -- bash -euo pipefail -c '
    sleep 600 & a=$!
    sleep 600 & b=$!
    gjs "'"$REPO"'/tests/linux-desktops/gnome-shell-harness.js" "'"$VARIANT"'" "$a,$b" &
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
  exit 0
fi

VARIANT="$3"
MAJOR="$4"
BASE="/tmp/gnome-$PHASE"
rm -rf "$BASE"
export XDG_RUNTIME_DIR="$BASE/xdg"
export XDG_DATA_HOME="$BASE/data"
export XDG_CONFIG_HOME="$BASE/config"
export XDG_CACHE_HOME="$BASE/cache"
mkdir -m 700 -p "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME"

if [ -z "${KAIROS_IN_SESSION:-}" ]; then
  export KAIROS_IN_SESSION=1
  exec dbus-run-session -- bash "$0" "$TEST_BIN" "$PHASE" "$VARIANT" "$MAJOR"
fi

EXT_DIR="$XDG_DATA_HOME/gnome-shell/extensions/kairos-focus@obayy.dev"
mkdir -p "$EXT_DIR"
cp "$REPO/packaging/gnome-extension/$VARIANT/extension.js" "$EXT_DIR/extension.js"
cp "$REPO/packaging/gnome-extension/$VARIANT/capture.js" "$EXT_DIR/capture.js"
cp "$REPO/packaging/gnome-extension/$VARIANT/metadata.json" "$EXT_DIR/metadata.json"

if [ "$PHASE" = "broken" ]; then
  if [ "$VARIANT" = "modern" ]; then
    cat > "$EXT_DIR/capture.js" <<'EOF'
import Missing from 'gi://KairosMissingTypelib';
export class WindowCapture { constructor() { void Missing; } }
EOF
  else
    cat > "$EXT_DIR/capture.js" <<'EOF'
const Missing = imports.gi.KairosMissingTypelib;
var WindowCapture = class WindowCapture { constructor() { void Missing; } };
EOF
  fi
fi

gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions "['kairos-focus@obayy.dev']"
gsettings set org.gnome.shell disable-extension-version-validation true 2>/dev/null || true
gsettings set org.gnome.shell welcome-dialog-last-shown-version '99.0' 2>/dev/null || true
gsettings set org.gnome.desktop.interface enable-animations false 2>/dev/null || true
gsettings set org.gnome.mutter experimental-features "['scale-monitor-framebuffer']" 2>/dev/null || true

export LIBGL_ALWAYS_SOFTWARE=1
export GALLIUM_DRIVER=llvmpipe
MON="1920x1080"
if [ "${KAIROS_GNOME_BENCH:-0}" = "1" ]; then
  MON="3840x2160"
fi
export MUTTER_DEBUG_DUMMY_MODE_SPECS="${MON}@60.0"

LOG="$BASE/gnome-shell.log"
gnome-shell --headless --wayland --virtual-monitor "$MON" >"$LOG" 2>&1 &
SHELL_PID=$!
trap 'status=$?; if [ "$status" -ne 0 ]; then echo "=== gnome-extensions info ($PHASE) ==="; gnome-extensions info kairos-focus@obayy.dev 2>&1 || true; echo "=== gnome-shell.log ($PHASE) ==="; tail -100 "$LOG" || true; fi; kill "$SHELL_PID" 2>/dev/null || true; wait "$SHELL_PID" 2>/dev/null || true' EXIT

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

wait_for has_extension || { echo "extension did not come up on D-Bus ($PHASE)"; exit 1; }

# Verify extension state and no load errors directly from GNOME Shell's own Extensions D-Bus interface.
# (gnome-extensions CLI talks to org.gnome.Shell.Extensions service which may not be installed in minimal containers.)
python3 - <<'PY'
import sys, gi
gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib
c = Gio.bus_get_sync(Gio.BusType.SESSION, None)
res = c.call_sync(
    "org.gnome.Shell", "/org/gnome/Shell", "org.gnome.Shell.Extensions",
    "GetExtensionInfo", GLib.Variant("(s)", ("kairos-focus@obayy.dev",)),
    None, Gio.DBusCallFlags.NONE, 2000, None,
)
info = res.unpack()[0]
state = info.get("state")
err = info.get("error", "")
print(f"extension info: uuid={info.get('uuid')} state={state} error={err!r}")
# ExtensionState.ENABLED / ACTIVE == 1 across GNOME 40..51.
if state != 1 or err:
    sys.exit(1)
PY
if grep -i 'kairos-focus' "$LOG" | grep -iE 'error|exception|failed' >/dev/null 2>&1; then
  echo "shell log contained extension error:"
  grep -i 'kairos-focus' "$LOG"
  exit 1
fi

# Wait for GNOME Shell startup (including its initial Activities Overview) to finish,
# then close Overview and verify OverviewActive is false so test windows get focus.
for _ in $(seq 50); do
  grep -q 'GNOME Shell started at' "$LOG" 2>/dev/null && break
  sleep 0.2
done
for _ in $(seq 25); do
  dbus-send --session --print-reply --dest=org.gnome.Shell /org/gnome/Shell \
    org.freedesktop.DBus.Properties.Set string:org.gnome.Shell string:OverviewActive variant:boolean:false >/dev/null 2>&1 || true
  if dbus-send --session --print-reply --dest=org.gnome.Shell /org/gnome/Shell \
    org.freedesktop.DBus.Properties.Get string:org.gnome.Shell string:OverviewActive 2>/dev/null | grep -q 'boolean false'; then
    break
  fi
  sleep 0.2
done
sleep 0.3

WAYLAND_DISPLAY=$(ls "$XDG_RUNTIME_DIR" | grep -E '^wayland-[0-9]+$' | head -n 1)
export WAYLAND_DISPLAY
export XDG_SESSION_TYPE=wayland
export XDG_CURRENT_DESKTOP=GNOME
PUB_X=$(sed -n 's/.*Using public X11 display \(:[0-9]\+\).*/\1/p' "$LOG" | tail -n 1 || true)
if [ -n "$PUB_X" ]; then
  export DISPLAY="$PUB_X"
else
  X_SOCK=$(ls /tmp/.X11-unix 2>/dev/null | grep -E '^X[0-9]+$' | sort | head -n 1 || true)
  [ -n "$X_SOCK" ] && export DISPLAY=":${X_SOCK#X}"
fi
XAUTH=$(ls -t "$XDG_RUNTIME_DIR"/.mutter-Xwaylandauth.* 2>/dev/null | head -n 1 || true)
[ -n "$XAUTH" ] && export XAUTHORITY="$XAUTH"
echo "session ready ($PHASE): WAYLAND_DISPLAY=$WAYLAND_DISPLAY DISPLAY=${DISPLAY:-none} XAUTHORITY=${XAUTHORITY:-none}"

export KAIROS_GNOME_WINDOW="$REPO/tests/linux-desktops/gnome-window.py"
if [ "$PHASE" = "normal" ]; then
  if [ "$MAJOR" -lt 42 ]; then
    export KAIROS_EXPECT_UNSUPPORTED=1
  fi
  "$TEST_BIN" --ignored --test-threads=1 --nocapture \
    platform::linux::desktop_tests::gnome_frames_captures_only_the_focused_window
else
  "$TEST_BIN" --ignored --test-threads=1 --nocapture \
    platform::linux::desktop_tests::gnome_focus_survives_broken_capture
fi
