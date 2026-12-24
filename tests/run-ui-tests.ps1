$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Push-Location $root
try {
    & node (Join-Path $PSScriptRoot "test-agent-cli.mjs")
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & node (Join-Path $PSScriptRoot "test-sse-streaming.mjs")
    exit $LASTEXITCODE
} finally {
    Pop-Location
}