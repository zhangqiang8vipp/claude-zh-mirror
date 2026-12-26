#!/usr/bin/env bash
set -e
unset WSL_DISTRO_NAME WSL_INTEROP WSLENV WSL2_GUI_APPS_ENABLED
export TZ="America/New_York"
export LANG="en_US.UTF-8"
export LC_ALL="en_US.UTF-8"
export DISPLAY=":99"
export XDG_RUNTIME_DIR="/run/user/1000"
export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/1000/bus"

# Enable Linux AT-SPI accessibility tree (read-only mirror, no OCR / no extra API calls)
gsettings set org.gnome.desktop.interface toolkit-accessibility true 2>/dev/null || true

# Stop any existing DISPLAY=:0 claude-desktop or old :99 VNC
pkill -x claude-desktop 2>/dev/null || true
pkill -f "Xvnc :99" 2>/dev/null || true
pkill -f "websockify.*6080" 2>/dev/null || true
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
sleep 1

# Openbox config: auto-maximize Claude without titlebar decorations
mkdir -p /home/claude/.config/openbox
cat <<'OBEOF' > /home/claude/.config/openbox/rc.xml
<?xml version="1.0" encoding="UTF-8"?>
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <focus>
    <focusPolicy>ClickToFocus</focusPolicy>
    <focusNew>yes</focusNew>
    <raiseOnFocus>yes</raiseOnFocus>
  </focus>
  <applications>
    <application class="*">
      <decor>no</decor>
      <maximized>true</maximized>
    </application>
  </applications>
</openbox_config>
OBEOF

# 1. Start isolated virtual X11 display :99 (1600x900, AlwaysShared + never idle-disconnect!)
Xvnc :99 -geometry 1600x900 -depth 24 -SecurityTypes None -localhost yes -rfbport 5999 -AlwaysShared -IdleTimeout=0 -MaxConnectionTime=0 -MaxDisconnectionTime=0 >/tmp/xvnc99.log 2>&1 &
XVNC_PID=$!
sleep 1.5

# 2. Start Openbox window manager on :99
openbox --config-file /home/claude/.config/openbox/rc.xml >/tmp/openbox99.log 2>&1 &
sleep 0.5

# 2b. Start tint2 taskbar on :99 (click to switch between Claude app and Chrome)
mkdir -p /home/claude/.config/tint2
tint2 -c /home/claude/.config/tint2/tint2rc >/tmp/tint2-99.log 2>&1 &
sleep 0.5

# 3. Start noVNC websockify on 127.0.0.1:6080 with 20s heartbeat (prevents WSL2 idle TCP drop!)
websockify --heartbeat=20 --web=/usr/share/novnc 127.0.0.1:6080 127.0.0.1:5999 >/tmp/novnc99.log 2>&1 &
sleep 0.5

# 4. Unlock GNOME Keyring and launch Claude Desktop on :99 (with --disable-gpu so zero WebGL errors!)
if [ -z "$DBUS_SESSION_BUS_ADDRESS" ] && [ -S "/run/user/$(id -u)/bus" ]; then
  export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus"
fi
if ! pgrep -u "$(id -u)" -x gnome-keyring-daemon >/dev/null 2>&1; then
  eval "$(printf "\n" | gnome-keyring-daemon --unlock --components=secrets 2>/dev/null)" || true
fi

trap 'pkill -P $$ 2>/dev/null || true; exit 0' TERM INT

while true; do
  if ! kill -0 "$XVNC_PID" 2>/dev/null; then
    exit 1
  fi
  if ! pgrep -f "websockify.*6080" >/dev/null 2>&1; then
    websockify --heartbeat=20 --web=/usr/share/novnc 127.0.0.1:6080 127.0.0.1:5999 >/tmp/novnc99.log 2>&1 &
  fi
  if ! pgrep -x tint2 >/dev/null 2>&1; then
    tint2 -c /home/claude/.config/tint2/tint2rc >/tmp/tint2-99.log 2>&1 &
  fi
  # Launch Claude only when the main process is not running. Re-running the
  # single-instance binary while it is alive steals focus back to Claude every
  # loop iteration and makes the :99 window switcher appear broken.
  if ! pgrep -u "$(id -u)" -f '^/usr/lib/claude-desktop/claude-desktop --disable-gpu' >/dev/null 2>&1; then
    CLAUDE_A11Y_FLAG="--force-renderer-accessibility"
    if [ -f /home/claude/.config/claude-zh-a11y.disabled ]; then
      CLAUDE_A11Y_FLAG=""
    fi
    # shellcheck disable=SC2086
    /usr/bin/claude-desktop --disable-gpu --password-store=gnome-libsecret $CLAUDE_A11Y_FLAG >>/tmp/claude-desktop99.log 2>&1 || true
  fi
  sleep 1.2
done