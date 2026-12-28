#!/usr/bin/env bash
# Pure native launcher for official Linux Claude Desktop inside WSL.
# Passes NO automation / --disable-gpu flags so WSLg uses native GPU rendering.
unset WSL_DISTRO_NAME WSL_INTEROP WSLENV WSL2_GUI_APPS_ENABLED
export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
if [ -f /etc/timezone ]; then
  export TZ="$(head -n 1 /etc/timezone | tr -d '[:space:]')"
fi

MY_UID="$(id -u)"
if [ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && [ -S "/run/user/${MY_UID}/bus" ]; then
  export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${MY_UID}/bus"
fi
if command -v gnome-keyring-daemon >/dev/null 2>&1 && ! pgrep -u "$MY_UID" -x gnome-keyring-daemon >/dev/null 2>&1; then
  eval "$(printf "\n" | gnome-keyring-daemon --unlock --components=secrets 2>/dev/null)" || true
fi

BIN=""
for cand in /usr/bin/claude-desktop /usr/lib/claude-desktop/claude-desktop; do
  if [ -x "$cand" ]; then
    BIN="$cand"
    break
  fi
done
if [ -z "$BIN" ]; then
  echo "claude-desktop binary not found in /usr/bin or /usr/lib/claude-desktop" >&2
  exit 127
fi

exec "$BIN" --password-store=gnome-libsecret "$@"
