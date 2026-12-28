#!/usr/bin/env bash
set -e
unset WSL_DISTRO_NAME WSL_INTEROP WSLENV WSL2_GUI_APPS_ENABLED
export HOME="${HOME:-/home/claude}"
export TZ="${TZ:-America/New_York}"
if [ -f /etc/timezone ]; then
  export TZ="$(head -n 1 /etc/timezone | tr -d '[:space:]')"
fi
export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
export DISPLAY=":99"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$(id -u)/bus"

# Enable Linux AT-SPI accessibility tree (read-only mirror, no OCR / no extra API calls)
gsettings set org.gnome.desktop.interface toolkit-accessibility true 2>/dev/null || true

# Stop any existing DISPLAY=:0 claude-desktop or old :99 Xvnc
pkill -x claude-desktop 2>/dev/null || true
pkill -f "Xvnc :99" 2>/dev/null || true
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
sleep 1

# Openbox config: auto-maximize Claude without titlebar decorations
mkdir -p "$HOME/.config/openbox"
cat <<'OBEOF' > "$HOME/.config/openbox/rc.xml"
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
openbox --config-file "$HOME/.config/openbox/rc.xml" >/tmp/openbox99.log 2>&1 &
sleep 0.5

# 2b. Start tint2 taskbar on :99 (click to switch between Claude app and Chrome)
mkdir -p "$HOME/.config/tint2"
tint2 -c "$HOME/.config/tint2/tint2rc" >/tmp/tint2-99.log 2>&1 &
sleep 0.5

# 3. Unlock GNOME Keyring and launch Claude Desktop on :99 (noVNC websockify runs in claude-novnc.service)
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
  if ! pgrep -x tint2 >/dev/null 2>&1; then
    tint2 -c "$HOME/.config/tint2/tint2rc" >/tmp/tint2-99.log 2>&1 &
  fi
  # Launch Claude only when the main process is not running. Re-running the
  # single-instance binary while it is alive steals focus back to Claude every
  # loop iteration and makes the :99 window switcher appear broken.
  if ! pgrep -u "$(id -u)" -f '^/usr/lib/claude-desktop/claude-desktop --disable-gpu' >/dev/null 2>&1; then
    CLAUDE_A11Y_FLAG="--force-renderer-accessibility"
    if [ -f "$HOME/.config/claude-zh-a11y.disabled" ]; then
      CLAUDE_A11Y_FLAG=""
    fi
    # shellcheck disable=SC2086
    /usr/bin/claude-desktop --disable-gpu --password-store=gnome-libsecret $CLAUDE_A11Y_FLAG >>/tmp/claude-desktop99.log 2>&1 || true
  fi
  sleep 1.2
done