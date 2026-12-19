$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$rootForWsl = $root -replace "\\", "/"
$posix = (& wsl.exe -d claude -u claude -- wslpath -a -u $rootForWsl 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or -not $posix) {
    Write-Error "无法把仓库路径传给 WSL: $root"
    exit 1
}
& wsl.exe -d claude -u claude -- bash -lc "cd '$posix' && PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p 'test_*.py' -v"
exit $LASTEXITCODE