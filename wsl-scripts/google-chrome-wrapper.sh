#!/usr/bin/env bash
export TZ="America/New_York"
export LANG="en_US.UTF-8"
export LC_ALL="en_US.UTF-8"
exec /usr/bin/google-chrome --lang=en-US --no-first-run --no-default-browser-check "$@"
