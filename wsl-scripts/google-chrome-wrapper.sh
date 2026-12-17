#!/usr/bin/env bash
unset WSL_DISTRO_NAME WSL_INTEROP WSLENV WSL2_GUI_APPS_ENABLED
export TZ="America/New_York"
export LANG="en_US.UTF-8"
export LC_ALL="en_US.UTF-8"
exec /usr/bin/google-chrome --lang=en-US --no-first-run --no-default-browser-check "$@"
