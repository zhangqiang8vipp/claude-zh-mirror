@echo off
REM Single-instance guard: if Claude ZH window is already open, just bring it to front and exit!
powershell.exe -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; if ($ws.AppActivate('Claude ZH')) { exit 10 } else { exit 0 }"
if %errorlevel%==10 exit /b 0

REM Also prevent concurrent startup race if node server is already booting
powershell.exe -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:18765/api/vnc-ready' -TimeoutSec 1 -UseBasicParsing; if ($r.StatusCode -eq 200) { exit 20 } } catch {}; exit 0"
if %errorlevel%==20 (
  start "" msedge.exe --app=http://127.0.0.1:18765 --window-size=1500,880
  exit /b 0
)

REM Fresh single-instance startup
taskkill /F /IM clip-watch.exe >nul 2>&1
powershell.exe -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*mirror-ui*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
start "" /b wsl.exe -d claude -u root -- systemctl start mihomo claude-vnc claude-clip-sse
start "" /b node "D:\dev\wsl\claude\mirror-ui\server.js"
timeout /t 1 /nobreak >nul
start "" msedge.exe --app=http://127.0.0.1:18765 --window-size=1500,880
