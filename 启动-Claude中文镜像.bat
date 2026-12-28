@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist "app\ClaudeZH.exe" (
  echo [Claude ZH] 未找到 app\ClaudeZH.exe，请先下载完整 Release 包或执行：
  echo   dotnet publish desktop-shell\ClaudeZH.csproj -c Release -o app
  pause
  exit /b 1
)

if not exist "config.json" if exist "config.example.json" (
  copy /Y "config.example.json" "config.json" >nul
)

if not exist "v2\node_modules" (
  echo [Claude ZH] 首次运行，正在安装 v2 后端依赖...
  where pnpm >nul 2>&1
  if %errorlevel%==0 (
    call pnpm --dir v2 install --prod
  ) else (
    where npm >nul 2>&1
    if %errorlevel%==0 (
      call npm --prefix v2 install --omit=dev
    ) else (
      echo [Claude ZH] 未检测到 Node.js / pnpm，请先安装 Node.js LTS 后再双击本文件。
      pause
      exit /b 1
    )
  )
)

start "" "%~dp0app\ClaudeZH.exe"
