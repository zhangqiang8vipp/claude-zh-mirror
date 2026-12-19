$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$rootForWsl = $root -replace "\\", "/"
$posix = (& wsl.exe -d claude -u claude -- wslpath -a -u $rootForWsl 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or -not $posix) {
    Write-Error "无法把仓库路径传给 WSL: $root"
    exit 1
}
& wsl.exe -d claude -u claude -- bash -lc "cd '$posix' && PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py' -v"
$code = $LASTEXITCODE
if ($code -ne 0) { exit $code }

# 模拟 SSE 流式分片 UI 回归测试（需要后端 127.0.0.1:18765 正在运行）
try {
    $ready = Invoke-RestMethod -Uri "http://127.0.0.1:18765/api/vnc-ready" -TimeoutSec 2
} catch {
    Write-Host "[skip] 后端 127.0.0.1:18765 未运行，跳过模拟 SSE 流式分片 UI 测试（可启动程序后运行 tests\run-ui-tests.bat）"
    exit 0
}
& node (Join-Path $PSScriptRoot "test-sse-streaming.mjs")
exit $LASTEXITCODE