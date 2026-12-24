$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
# WSL 已禁用 /mnt 自动挂载：把 tests 与 wsl-scripts 打成 tar 经 stdin 送进 WSL 临时目录再跑
$stage = Join-Path $env:TEMP ("mirror-ui-tests-" + [guid]::NewGuid().ToString("N") + ".tar")
$b64File = $stage + ".b64"
& tar.exe -cf $stage -C $root tests wsl-scripts
if ($LASTEXITCODE -ne 0) {
    Write-Error "打包 tests / wsl-scripts 失败"
    exit 1
}
[IO.File]::WriteAllBytes($b64File, [Text.Encoding]::ASCII.GetBytes([Convert]::ToBase64String([IO.File]::ReadAllBytes($stage))))
Remove-Item -LiteralPath $stage -Force -ErrorAction SilentlyContinue
& wsl.exe -d claude -u claude -- bash -lc "rm -rf /tmp/mirror-tests-repo && mkdir -p /tmp/mirror-tests-repo"
cmd.exe /c "wsl.exe -d claude -u claude -- bash -lc `"base64 -d | tar -xf - -C /tmp/mirror-tests-repo`" < `"$b64File`""
$code = $LASTEXITCODE
Remove-Item -LiteralPath $b64File -Force -ErrorAction SilentlyContinue
if ($code -ne 0) {
    Write-Error "无法把 tests 传到 WSL"
    exit 1
}
& wsl.exe -d claude -u claude -- bash -lc "cd /tmp/mirror-tests-repo && PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py' -v"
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