#!/usr/bin/env bash
# xdg-open / "Get started" launcher for Chrome on the isolated :99 desktop.
# Same software/Mesa flags the workbench uses for WSL Chrome, so the GPU
# process doesn't die with "GPU process isn't usable. Goodbye." on Xvnc :99.
unset WSL_DISTRO_NAME WSL_INTEROP WSLENV WSL2_GUI_APPS_ENABLED
export DISPLAY="${DISPLAY:-:99}"
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/1000}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/1000/bus}"
export TZ="America/New_York"
export LANG="en_US.UTF-8"
export LC_ALL="en_US.UTF-8"
export MESA_LOADER_DRIVER_OVERRIDE="${MESA_LOADER_DRIVER_OVERRIDE:-d3d12}"
export GALLIUM_DRIVER="${GALLIUM_DRIVER:-d3d12}"
export LIBGL_ALWAYS_SOFTWARE="${LIBGL_ALWAYS_SOFTWARE:-0}"
export MESA_D3D12_DEFAULT_ADAPTER_NAME="${MESA_D3D12_DEFAULT_ADAPTER_NAME:-Intel}"
exec /usr/bin/google-chrome --lang=en-US --no-first-run --no-default-browser-check \
  --use-gl=angle --use-angle=gl --ignore-gpu-blocklist --enable-unsafe-swiftshader \
  --disable-gpu-rasterization "$@"